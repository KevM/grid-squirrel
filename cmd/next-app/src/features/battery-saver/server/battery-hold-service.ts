import { isNotAppliedFailure, recordCommandAccess, reserveFailure, validReserve } from './reserve-access';
import { randomUUID } from 'node:crypto';
import { withIoDeadline } from '@/lib/io-deadline';
import { TeslaClient } from '@/lib/tesla-client';
import { TeslaAuthError } from '@/lib/tesla-fleet-errors';
import { BatteryHoldRepo, START_LEASE_MS } from './battery-hold-repo';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import type { BatteryHold } from '@/lib/db';
import { seedHoldMonitoring } from '@/features/battery-saver/domain/battery-hold-monitoring';
import { logEvent } from '@/lib/observability';
import { computeTargetReserve, planReserve } from '@/features/battery-saver/domain/battery-hold-rules';

export { restoreBattery, type RestoreDeps, type RestoreResult } from './restore-battery';
export { START_LEASE_MS };
export { computeTargetReserve };

const START_RESERVE_SETTLE_MS = 60 * 1000;
/** The Tesla command must give up well inside the start lease renewed just before it. */
export const START_COMMAND_DEADLINE_MS = 60 * 1000;
export const SAFETY_HOLD_MS = 8 * 60 * 60 * 1000; // 8h backstop

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

export type ParkResult =
  | { status: 'starts_paused' }
  | { status: 'ok'; hold: BatteryHold }
  | { status: 'already_active'; hold: BatteryHold }
  | { status: 'no_soc' }
  | { status: 'reserve_sync_pending' }
  | { status: 'needs_choice'; options: [80, 100] }
  | { status: 'needs_reauth' }
  | { status: 'commands_denied' }
  | { status: 'error'; message: string };

export interface ParkDeps {
  client: TeslaClient; repo: BatteryHoldRepo; siteId: string; now?: Date;
  userId?: string;
  mode?: 'auto' | 'timer';
  durationHours?: number;
  reserveChoice?: 80 | 100;
}

function pausedStart(stage: 'entry' | 'dispatch'): ParkResult {
  logEvent('warn', 'battery-hold.start-blocked', { stage });
  return { status: 'starts_paused' };
}

export async function parkBattery(
  deps: ParkDeps,
): Promise<ParkResult> {
  const { repo, siteId } = deps;
  if (!await repo.startsAllowed()) return pausedStart('entry');
  let claimKey = await repo.getStartClaimKey(siteId);
  // Discover hardware before acquiring a fallback lease. A live lease deliberately
  // prevents changing identity, and the reserve read must happen under the final key.
  if (claimKey === `site:${siteId}` && deps.userId) {
    const { SiteMembershipJoinRepo } = await import('@/lib/site-membership-join-repo');
    const memberships = new SiteMembershipJoinRepo();
    const member = (await memberships.membersForUser(deps.userId)).find(m => m.site_id === siteId);
    if (!member || member.suspended || member.paused) return { status: 'needs_reauth' };
    try {
      const info = await deps.client.getEnergySiteInfo(siteId);
      if (typeof info?.id === 'string' && info.id.trim()) {
        await memberships.recordMissingHardware(siteId, deps.userId, member.tesla_energy_site_id, info.id);
        claimKey = await repo.getStartClaimKey(siteId);
        if (claimKey !== info.id) return { status: 'error', message: 'Home details changed. Try again.' };
      }
    } catch (error) {
      return reserveFailure(error, 'Couldn’t verify this Powerwall. Try again.');
    }
  }
  const owner = randomUUID();
  if (!await repo.claimStart(claimKey, owner)) {
    return { status: 'error', message: 'Battery Saver is already updating.' };
  }
  try {
    // Duplicate site rows can each carry an active hold, and the lookup returns
    // only the newest. Retire one at a time and look again, so a start never
    // commands the Powerwall while another hold still controls it.
    for (let existing = await repo.getActiveHoldForClaim(claimKey); existing;
         existing = await repo.getActiveHoldForClaim(claimKey)) {
      if (!await repo.retireUnrestorableHold(existing.id)) {
        return existing.site_id === siteId
          ? { status: 'already_active', hold: existing }
          : { status: 'error', message: 'Battery Saver is already active on this Powerwall.' };
      }
      logEvent('warn', 'battery-hold.retired-no-usable-members', { siteId: existing.site_id });
    }
    return await parkBatteryWithClaim(deps, claimKey, owner);
  } finally {
    await repo.releaseStart(claimKey, owner);
  }
}

async function parkBatteryWithClaim(
  { client, repo, siteId, userId, now = new Date(), mode = 'auto', durationHours, reserveChoice }: ParkDeps,
  claimKey: string,
  owner: string,
): Promise<ParkResult> {
  if (mode === 'timer') {
    if (durationHours === undefined || durationHours === null || typeof durationHours !== 'number' || Number.isNaN(durationHours) || durationHours <= 0) {
      return { status: 'error', message: 'Valid duration in hours is required for timer mode.' };
    }
  }

  let live: { percentage_charged: number; load_power: number; timestamp: string };
  let info: { backup_reserve_percent: number; id?: string };
  let lastRestored: BatteryHold | null;
  try {
    [live, info, lastRestored] = await Promise.all([
      client.getLiveStatus(siteId), client.getEnergySiteInfo(siteId), repo.getLatestRestoredHoldForClaim(claimKey),
    ]);
  } catch (e) {
    return reserveFailure(e, errMsg(e));
  }

  if (typeof info?.id === 'string' && info.id.trim() && info.id !== claimKey) {
    return { status: 'error', message: 'Home details changed. Try again.' };
  }
  const originalReserve = info?.backup_reserve_percent;
  if (!validReserve(originalReserve)) {
    return { status: 'error', message: 'Tesla did not return a valid backup reserve. Battery Saver wasn’t turned on.' };
  }
  // A successful restore command can precede Tesla's cached site_info update.
  // Do not mistake the just-stopped hold target for a new original reserve.
  if (lastRestored?.restored_at
      && now.getTime() - lastRestored.restored_at.getTime() < START_RESERVE_SETTLE_MS
      && lastRestored.original_reserve !== lastRestored.target_reserve
      && originalReserve === lastRestored.target_reserve) {
    return { status: 'reserve_sync_pending' };
  }

  const soc = live?.percentage_charged;
  const plan = planReserve(soc);
  if (!plan) return { status: 'no_soc' };

  const loadPower = live?.load_power;
  if (typeof loadPower !== 'number' || Number.isNaN(loadPower)) {
    return { status: 'error', message: 'Couldn’t read your current Home use from Tesla. Battery Saver wasn’t turned on.' };
  }

  let target: number;
  if (plan.ambiguous) {
    if (reserveChoice !== 80 && reserveChoice !== 100) return { status: 'needs_choice', options: plan.options! };
    target = reserveChoice;
  } else {
    target = plan.target;
  }

  const holdMs = mode === 'timer'
    ? Math.round((durationHours ?? 0) * 60 * 60 * 1000)
    : SAFETY_HOLD_MS;

  // Tesla rate-limit retries can outlast the lease taken at the start. Confirm we
  // still own it (extending it) before commanding, and abandon the command before
  // the renewed lease could lapse, so no second start can slip in alongside us.
  if (!await repo.renewStart(claimKey, owner)) {
    if (!await repo.startsAllowed()) return pausedStart('dispatch');
    return { status: 'error', message: 'Battery Saver is already updating.' };
  }
  try {
    logEvent('info', 'battery-hold.reserve-command', { operation: 'start' });
    const resp = await withIoDeadline(START_COMMAND_DEADLINE_MS, () => client.setBackupReserve(siteId, target));
    if (userId) {
      await recordCommandAccess(repo, siteId, userId, 'allowed');
    }
    if (resp?.Message && /Max Backup Reserve/i.test(resp.Message)) {
      console.warn(`[BatteryHold] unexpected clamp for ${siteId}: sent ${target}, got "${resp.Message}"`);
    }
  } catch (e) {
    if (!isNotAppliedFailure(e)) logEvent('warn', 'battery-hold.reserve-unconfirmed', { operation: 'start', result: 'uncertain' });
    if (e instanceof TeslaAuthError && e.status === 403 && userId) {
      await recordCommandAccess(repo, siteId, userId, 'denied');
      return { status: 'commands_denied' };
    }
    return reserveFailure(e, errMsg(e));
  }
  let hold: BatteryHold;
  try {
    hold = await repo.createHold({
      siteId,
      originalReserve,
      targetReserve: target,
      parkedSoc: soc,
      baselineLoadW: loadPower,
      safetyExpiresAt: new Date(now.getTime() + holdMs),
      mode,
      startedByUserId: userId,
    });
  } catch (dbError) {
    logEvent('warn', 'battery-hold.reserve-unconfirmed', { operation: 'start', result: 'tracking_failed' });
    console.error(`[BatteryHold] Failed to write hold to database for site ${siteId}. Attempting compensating restore to ${originalReserve}%...`, dbError);
    try {
      logEvent('info', 'battery-hold.reserve-command', { operation: 'compensate' });
      await client.setBackupReserve(siteId, originalReserve);
    } catch (restoreError) {
      console.error(`[BatteryHold] Compensating restore failed for site ${siteId}:`, restoreError);
    }
    return { status: 'error', message: `Database error: ${errMsg(dbError)}` };
  }
  // The app's first Live Activity state and the first push carry the figures read above.
  // The hold already started, so a failed write only leaves it for the first check.
  const monitoring = seedHoldMonitoring(hold, live, now);
  try {
    await repo.recordMonitoring(hold.id, monitoring);
    hold = { ...hold, monitoring };
  } catch {
    console.warn(`[BatteryHold] Initial monitoring write failed for hold ${hold.id}`);
  }
  return { status: 'ok', hold };
}

/** Build a TeslaClient for a site (null if no usable tokens). Delegate to shared factory in tesla-client-factory. */
export function createSiteTeslaClient(siteId: string): Promise<TeslaClient | null> {
  return createTeslaClientForSite(siteId);
}
