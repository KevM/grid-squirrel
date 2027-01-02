import { pool } from '../db';
import { setUserHistoryRetryAfter as writeRetryAfter } from '../history-maintenance';
import { formatSiteDate } from '../date-utils';
import { toNullableDate } from './row';
import type { StoredHistorySummary } from '@/features/solar/contracts/history-onboarding';

export async function getUserHistoryRetryAfter(userId: string | null | undefined): Promise<Date | null> {
  if (!userId) return null;
  const res = await pool.query<{ tesla_history_retry_after: Date | string | null }>(
    'SELECT tesla_history_retry_after FROM "User" WHERE id = $1',
    [userId],
  );
  return toNullableDate(res.rows[0]?.tesla_history_retry_after);
}

export function setUserHistoryRetryAfter(userId: string, retryAt: Date) {
  return writeRetryAfter(pool, userId, retryAt);
}

export async function getStoredHistorySummary(siteId: string, timeZone: string): Promise<StoredHistorySummary> {
  const res = await pool.query<{
    stored_days: number | string | null;
    earliest_day: Date | string | null;
    latest_day: Date | string | null;
  }>(
    `SELECT
       COUNT(*)::int AS stored_days,
       MIN(day_start) AS earliest_day,
       MAX(day_start) AS latest_day
     FROM "EnergyDayArchive"
     WHERE site_id = $1 AND status <> 'empty'`,
    [siteId],
  );
  const row = res.rows[0];
  const earliestDate = toNullableDate(row?.earliest_day);
  const latestDate = toNullableDate(row?.latest_day);
  return {
    storedDays: Number(row?.stored_days ?? 0),
    earliestDay: earliestDate ? formatSiteDate(earliestDate, timeZone) : null,
    latestDay: latestDate ? formatSiteDate(latestDate, timeZone) : null,
  };
}
