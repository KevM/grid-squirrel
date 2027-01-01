import type { Pool } from 'pg';
import { formatSiteDate } from '@/lib/date-utils';
import { siteConnectionUserSql } from '@/lib/site-outage-sql';
import { siteHistoryStart } from '@/lib/site-history-start';
import { usableTeslaConnectionSql } from '@/lib/tesla-refresh-outcome';
import type { HistoryAccess, HistoryAccessBlocker } from '../contracts/history-access-contract';
import { resolveHistoryAccess } from '../domain/history-access';
import { historyWalkRatePlanSql, historyWalkStoredDataSql } from './walk-sql';

interface AccessRow {
  timezone: string | null;
  installed: Date;
  history_backfill_from: Date | null;
  first_active_on: string | null;
  active_days: number;
  opted_in: boolean;
  walk_started: boolean;
  walk_finished: boolean;
  walk_started_from: string | null;
  walk_checked_from: string | null;
  walk_finished_at: Date | null;
  loaded_from: Date | null;
  tesla_usable: boolean;
  has_rate_plan: boolean;
  has_data: boolean;
}

/**
 * The access state for one site, read in one query. The blockers use the same clauses as findSites,
 * so the offer appears only when the walk could start. Null when the site is missing or has no timezone.
 */
export async function readHistoryAccess(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<HistoryAccess | null> {
  const { rows } = await db.query<AccessRow>(
    `SELECT s.timezone, s.installed, s.history_backfill_from, s.first_active_on::text AS first_active_on,
            s.active_days, s.history_opted_in_at IS NOT NULL AS opted_in,
            b.site_id IS NOT NULL AS walk_started, b.finished_at IS NOT NULL AS walk_finished,
            b.started_from::text AS walk_started_from, b.checked_from::text AS walk_checked_from, b.finished_at AS walk_finished_at,
            (SELECT min(a.day_start) FROM "EnergyDayArchive" a
              WHERE a.site_id = s.id AND a.status IS DISTINCT FROM 'empty') AS loaded_from,
            COALESCE(${usableTeslaConnectionSql('u')}, false) AS tesla_usable,
            ${historyWalkRatePlanSql('s')} AS has_rate_plan,
            ${historyWalkStoredDataSql('s')} AS has_data
     FROM "Site" s
     LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
     LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
     WHERE s.id = $1`,
    [siteId],
  );
  const row = rows[0];
  if (!row || !row.timezone) return null;
  const tz = row.timezone;

  const blockedBy: HistoryAccessBlocker | null = !row.tesla_usable ? 'tesla'
    : !row.has_rate_plan ? 'rate_plan'
    : !row.has_data ? 'no_data'
    : null;

  return resolveHistoryAccess({
    today: formatSiteDate(now, tz),
    historyStart: siteHistoryStart(row.installed, row.history_backfill_from, tz).toString(),
    loadedBack: row.loaded_from ? formatSiteDate(row.loaded_from, tz) : null,
    activeDays: row.active_days,
    firstActiveOn: row.first_active_on,
    optedIn: row.opted_in,
    walkStarted: row.walk_started,
    walkFinished: row.walk_finished,
    walkStartedFrom: row.walk_started_from,
    walkCheckedFrom: row.walk_checked_from,
    walkFinishedAt: row.walk_finished_at ? row.walk_finished_at.toISOString() : null,
    blockedBy,
  });
}
