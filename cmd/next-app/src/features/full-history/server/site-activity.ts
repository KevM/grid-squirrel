import type { Pool } from 'pg';
import { pool } from '@/lib/db';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { errorFields, logEvent } from '@/lib/observability';
import { readHistoryAccess } from './history-access';
import type { HistoryAccess } from '../contracts/history-access-contract';

/**
 * Counts the site-local day of `now` once. Returns that day when it was counted, null when it was
 * already counted or the site has no time zone (the day is measured in the site's calendar).
 */
async function countSiteDay(db: Pick<Pool, 'query'>, siteId: string, now: Date, knownTimezone?: string | null): Promise<string | null> {
  const timezone = knownTimezone === undefined ? (await db.query<{ timezone: string | null }>(
    'SELECT timezone FROM "Site" WHERE id = $1',
    [siteId],
  )).rows[0]?.timezone : knownTimezone;
  if (!timezone) return null;

  const today = formatSiteDate(now, timezone);
  const res = await db.query(
    `UPDATE "Site"
     SET active_days = active_days + 1,
         last_active_on = $2::date,
         first_active_on = COALESCE(first_active_on, $2::date)
     WHERE id = $1 AND (last_active_on IS NULL OR last_active_on < $2::date)`,
    [siteId, today],
  );
  return (res.rowCount ?? 0) > 0 ? today : null;
}

/** Counts the site-local day of `now`; true when a day was counted. */
export async function recordSiteActivity(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<boolean> {
  return (await countSiteDay(db, siteId, now)) !== null;
}

/**
 * Shared by app visits and completed TRMNL dashboards. Use the poll time, not
 * callback time. A late callback must never move last_active_on backwards.
 * Displays already have the site timezone and need no access-state query.
 */
export async function countActivityDay(siteId: string, now: Date, knownTimezone?: string | null): Promise<void> {
  try {
    const countedDay = await countSiteDay(pool, siteId, now, knownTimezone);
    if (countedDay !== null) await new HistoryOnboardingRepo().ensureActive(siteId, countedDay);
  } catch (error) {
    logEvent('warn', 'site.activity.failed', { siteId, ...errorFields(error) });
  }
}

/** Web and iOS also need the current full-history offer. */
export async function touchSiteActivity(siteId: string, now = new Date()): Promise<HistoryAccess | null> {
  await countActivityDay(siteId, now);
  return readHistoryAccess(pool, siteId, now);
}
