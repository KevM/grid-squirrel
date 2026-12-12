import type { Pool } from 'pg';
import { pool } from '../db';
import { formatSiteDate } from '../date-utils';
import { HistoryOnboardingRepo } from '../history-onboarding-repo';
import { errorFields, logEvent } from '../observability';
import { readHistoryAccess } from './history-access';
import type { HistoryAccess } from './history-access-contract';

/**
 * Counts the site-local day of `now` once. Returns that day when it was counted, null when it was
 * already counted or the site has no time zone (the day is measured in the site's calendar).
 */
async function countSiteDay(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<string | null> {
  const { rows } = await db.query<{ timezone: string | null }>(
    'SELECT timezone FROM "Site" WHERE id = $1',
    [siteId],
  );
  const timezone = rows[0]?.timezone;
  if (!timezone) return null;

  const today = formatSiteDate(now, timezone);
  const res = await db.query(
    `UPDATE "Site"
     SET active_days = active_days + 1,
         last_active_on = $2::date,
         first_active_on = COALESCE(first_active_on, $2::date)
     WHERE id = $1 AND last_active_on IS DISTINCT FROM $2::date`,
    [siteId, today],
  );
  return (res.rowCount ?? 0) > 0 ? today : null;
}

/** Counts the site-local day of `now`; true when a day was counted. */
export async function recordSiteActivity(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<boolean> {
  return (await countSiteDay(db, siteId, now)) !== null;
}

/**
 * Records that a person opened the site, then returns its full-history access state. The first
 * counted day of a day also starts the solar layout scan (an existing scan row is left alone).
 * Failures of the count or the scan start are logged and never fail the caller.
 */
export async function touchSiteActivity(siteId: string, now = new Date()): Promise<HistoryAccess | null> {
  try {
    const countedDay = await countSiteDay(pool, siteId, now);
    if (countedDay !== null) await new HistoryOnboardingRepo().ensureActive(siteId, countedDay);
  } catch (error) {
    logEvent('warn', 'site.activity.failed', { siteId, ...errorFields(error) });
  }
  return readHistoryAccess(pool, siteId, now);
}
