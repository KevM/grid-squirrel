import type { ApnsEnvironment } from '../domain/activity-registration';
import { expireStale, pruneRetired, syncDesired } from './activity-snapshots';
import { withIoDeadline } from '@/lib/io-deadline';

export { MAX_LIVE_REGISTRATIONS_PER_HOLD, type ActivityRegistration, type ApnsEnvironment } from '../domain/activity-registration';
export { register, getHoldForSite } from './register-activity';
export { userCanAccessSite, remove } from './activity-access';
export { expireStale, pruneRetired, syncDesired };
export { ACTIVITY_RETENTION_HOURS } from './activity-snapshots';
export {
  claimForDelivery, completeDelivery, deferDelivery, disableInvalidToken, releaseClaims,
  DELIVERY_CLAIM_LEASE_SECONDS, type ClaimedActivity,
} from './activity-delivery-claims';

export const ACTIVITY_SYNC_BUDGET_MS = 2000;

/** Production APNs only on the production deployment; beta, preview and local accept sandbox only. */
export function allowedApnsEnvironments(env: Readonly<Record<string, string | undefined>> = process.env): ApnsEnvironment[] {
  return env.VERCEL_ENV === 'production' ? ['sandbox', 'production'] : ['sandbox'];
}

/**
 * Token-free cause for swallowed bookkeeping failures: the SQLSTATE, 'deadline',
 * or the error name. Never the message or pg detail, which can echo a row (the token).
 */
export function activityErrorTag(e: unknown): string {
  const code = (e as { code?: unknown } | null | undefined)?.code;
  if (code === 'IO_DEADLINE_EXCEEDED') return 'deadline';
  if (typeof code === 'string') return code;
  if (e instanceof Error) return e.message === 'I/O deadline exceeded' ? 'deadline' : e.name;
  return 'unknown';
}


/**
 * Push bookkeeping only: bounded, isolated from the caller's (possibly expired)
 * deadline, and never throws, so it can never block or fail reserve restoration.
 * Without a hold id it also expires stale registrations and prunes retired ones.
 */
export async function reconcileBatteryHoldActivities(holdId?: number): Promise<number | null> {
  try {
    return await withIoDeadline(ACTIVITY_SYNC_BUDGET_MS, async () => {
      if (holdId === undefined) {
        await expireStale();
        await pruneRetired();
      }
      return syncDesired(holdId);
    }, null);
  } catch (e) {
    console.warn(`[BatteryHold] Activity state sync deferred${holdId === undefined ? '' : ` for hold ${holdId}`}`, activityErrorTag(e));
    return null;
  }
}
