import { isTeslaConnectionRequired, TeslaRefreshError, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';
import type { TeslaClient } from '@/lib/tesla-client';
import { TeslaAuthError, isTeslaAuthError } from '@/lib/tesla-fleet-errors';
import { createTeslaClientForSiteMember } from '@/lib/tesla-client-factory';
import { checkIoDeadline } from '@/lib/io-deadline';
import type { BatteryHoldRepo } from './battery-hold-repo';

/** Failures that prove the command (or read) was never accepted: Tesla rejected the member's access,
 * or their refresh was rejected/backed off/unavailable before or right after a 401. Unlike a timeout,
 * these leave the outcome known, so another member can safely be tried. */
export function isNotAppliedFailure(e: unknown): boolean {
  return (e instanceof TeslaAuthError && (e.status === 401 || e.status === 403))
    || e instanceof TeslaRefreshError || e instanceof TeslaRefreshBackoffError || isTeslaConnectionRequired(e);
}

export function validReserve(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

export function reserveFailure(error: unknown, message: string):
  { status: 'needs_reauth' } | { status: 'error'; message: string } {
  return isTeslaAuthError(error) || isTeslaConnectionRequired(error)
    ? { status: 'needs_reauth' }
    : { status: 'error', message };
}

/** Try the connection first. Discover members only after a missing client or a definite rejection.
 * An invalid reading is evidence to report, not a reason to try another member. */
export async function readReserveWithFailover(
  siteId: string,
  connection: () => Promise<TeslaClient | null>,
  members: () => Promise<readonly (string | null)[]>,
): Promise<number> {
  async function* readers() {
    yield connection;
    for (const id of await members()) {
      if (id) yield () => createTeslaClientForSiteMember(siteId, id);
    }
  }
  let firstError: unknown;
  for await (const make of readers()) {
    checkIoDeadline();
    try {
      const reader = await make();
      if (!reader) continue;
      checkIoDeadline();
      return (await reader.getEnergySiteInfo(siteId)).backup_reserve_percent;
    } catch (error) {
      if (!isNotAppliedFailure(error)) throw error;
      firstError ??= error;
    }
  }
  throw firstError ?? new Error('No usable Tesla client for this site.');
}

// Permission bookkeeping must never obscure the actual command outcome.
export async function recordCommandAccess(
  repo: BatteryHoldRepo, siteId: string, userId: string, access: 'allowed' | 'denied',
) {
  try {
    if (access === 'allowed') await repo.clearCommandsDenied(siteId, userId);
    else await repo.markCommandsDenied(siteId, userId);
  } catch {
    console.warn(`[BatteryHold] Could not ${access === 'allowed' ? 'clear' : 'record'} command denial for site ${siteId}`);
  }
}
