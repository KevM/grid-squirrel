import { RESTORE_RETRY_MINUTES, type RestoreReason } from '../domain/restore-policy';
import { randomUUID } from 'node:crypto';
import { abortable, checkIoDeadline, withIoDeadline } from '@/lib/io-deadline';
import type { TeslaClient } from '@/lib/tesla-client';
import { TeslaAuthError } from '@/lib/tesla-fleet-errors';
import { createTeslaClientForSiteMember } from '@/lib/tesla-client-factory';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';
import { logEvent } from '@/lib/observability';
import type { BatteryHoldRepo } from './battery-hold-repo';
import { reconcileBatteryHoldActivities } from './battery-hold-activity-repo';
import { readReserveWithFailover, isNotAppliedFailure, recordCommandAccess, reserveFailure, validReserve } from './reserve-access';

export type RestoreResult =
  | { status: 'ok' }
  | { status: 'reserve_changed'; current: number }
  | { status: 'no_active_hold' }
  | { status: 'needs_reauth' }
  | { status: 'error'; message: string };

export interface RestoreDeps {
  /** Account deletion is not an explicit request to override a changed reserve. */
  accountDeletion?: boolean;
  client: TeslaClient | null; repo: BatteryHoldRepo; siteId: string;
  actorUserId?: string;
  reason: RestoreReason;
  expectedHoldId?: number;
  leaseOwner?: string;
}

export async function restoreBattery(deps: RestoreDeps): Promise<RestoreResult> {
  if (deps.leaseOwner) return restoreClaimedBattery(deps);
  // Manual stop uses the same claim as cron, bound to the hold observed here.
  let claimedId: number | undefined;
  const owner = randomUUID();
  let result: RestoreResult;
  try {
    result = await withIoDeadline(10000, async () => {
      const hold = await deps.repo.getActiveHold(deps.siteId);
      if (!hold || (deps.expectedHoldId !== undefined && hold.id !== deps.expectedHoldId)) return { status: 'no_active_hold' };
      claimedId = hold.id;
      if (!await deps.repo.claimHold(hold.id, owner)) return { status: 'error', message: 'Battery Saver is already updating. Try again in a moment.' };
      return restoreClaimedBattery({ ...deps, expectedHoldId: hold.id, leaseOwner: owner });
    });
  } catch (e) {
    result = { status: 'error', message: e instanceof Error ? e.message : String(e) };
  } finally {
    if (claimedId !== undefined) {
      try { await withIoDeadline(1000, () => deps.repo.releaseHold(claimedId!, owner)); }
      catch { console.warn(`[BatteryHold] Lease release deferred for hold ${claimedId}`); }
    }
  }
  // Push bookkeeping after the lease is released and outside the restore deadline.
  // Any claimed outcome may have changed the hold, so reconcile it; this never throws.
  if (claimedId !== undefined) await reconcileBatteryHoldActivities(claimedId);
  return result;
}

const uncertainMessage = 'Restoration outcome is uncertain; the next check will reconcile it.';
const uncertainRestore = (): RestoreResult => ({ status: 'error', message: uncertainMessage });

async function restoreClaimedBattery({ client, repo, siteId, reason, expectedHoldId, leaseOwner, actorUserId, accountDeletion }: RestoreDeps): Promise<RestoreResult> {
  const hold = await repo.getActiveHold(siteId);
  if (!hold || hold.id !== expectedHoldId || !leaseOwner || !await repo.ownsHold(hold.id, leaseOwner)) return { status: 'no_active_hold' };
  const isRecent = Date.now() - hold.created_at.getTime() < 5 * 60 * 1000;
  // During rollback a suspended connection cannot serve general requests.
  // Only recovery of an existing, leased hold can use its fallback members.
  const shared = siteMembershipEnabled() || !client;
  const candidates = shared ? await repo.getRestoreCandidates(hold.id, actorUserId) : [null];
  if (!client && !candidates.length) return { status: 'needs_reauth' };
  // Uncertain commands always reconcile via a read, including manual retries.
  if (accountDeletion || hold.restore_attempted_at || (reason !== 'manual' && !isRecent)) {
    let current: number;
    try { current = await readReserveWithFailover(siteId, async () => client, async () => candidates); }
    catch (e) { return reserveFailure(e, e instanceof Error ? e.message : String(e)); }
    if (!validReserve(current)) return { status: 'error', message: 'Tesla did not return a valid backup reserve.' };
    if (current !== hold.target_reserve && current !== hold.original_reserve) {
      checkIoDeadline();
      if (!await repo.markCancelled(hold.id, 'reserve_changed', current, leaseOwner)) return { status: 'error', message: 'The hold claim expired.' };
      return { status: 'reserve_changed', current };
    }
    if (hold.restore_attempted_at && current === hold.original_reserve) {
      checkIoDeadline();
      if (!await repo.markRestored(hold.id, reason, leaseOwner)) return { status: 'error', message: 'The hold claim expired.' };
      return { status: 'ok' };
    }
    if (hold.restore_attempted_at && Date.now() - hold.restore_attempted_at.getTime() < RESTORE_RETRY_MINUTES * 60000) {
      return { status: 'error', message: 'Previous restoration outcome is pending. Waiting before another command.' };
    }
  }
  for (const memberId of candidates) {
    const commandClient = memberId ? await createTeslaClientForSiteMember(siteId, memberId) : client;
    if (!commandClient) continue;
    // Persist before sending: abort/transport failure is NOT proof no command ran.
    if (!await repo.recordRestoreAttempt(hold.id, leaseOwner, reason)) return { status: 'error', message: 'Restoration is pending or the hold claim expired.' };
    try {
      checkIoDeadline();
      logEvent('info', 'battery-hold.reserve-command', { operation: 'restore' });
      await abortable(commandClient.setBackupReserve(siteId, hold.original_reserve));
    } catch (e) {
      if (isNotAppliedFailure(e)) {
        // Only Tesla's own 401/403 is a command-permission denial; a refresh failure says nothing about it.
        if (memberId && e instanceof TeslaAuthError) {
          await recordCommandAccess(repo, siteId, memberId, 'denied');
        }
        let cleared = false;
        try { cleared = await repo.clearRestoreAttempt(hold.id, leaseOwner); }
        catch { /* Keep the attempt marker when the write cannot be confirmed. */ }
        if (!cleared) return shared ? uncertainRestore() : { status: 'needs_reauth' };
        if (shared) continue;
        return { status: 'needs_reauth' };
      }
      return reserveFailure(e, uncertainMessage);
    }
    if (memberId) {
      await recordCommandAccess(repo, siteId, memberId, 'allowed');
    }
    checkIoDeadline();
    if (!await repo.markRestored(hold.id, reason, leaseOwner)) return { status: 'error', message: 'Restoration acknowledgement could not be saved; the next check will reconcile it.' };
    return { status: 'ok' };
  }
  return { status: 'needs_reauth' };
}
