import type { Pool } from 'pg';
import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate } from '../date-utils';
import { siteConnectionUserSql } from '../site-outage-sql';
import { siteHistoryStart } from '../site-history-start';
import { usableTeslaConnectionSql } from '../tesla-refresh-outcome';
import {
  FULL_HISTORY_DAYS_NEEDED,
  FULL_HISTORY_SETTLE_DAYS,
  type HistoryAccess,
  type HistoryAccessBlocker,
} from './history-access-contract';
import { historyWalkRatePlanSql, historyWalkStoredDataSql } from './walk-sql';

export interface HistoryAccessInput {
  /** Site-local today, YYYY-MM-DD. */
  today: string;
  historyStart: string;
  loadedBack: string | null;
  activeDays: number;
  firstActiveOn: string | null;
  optedIn: boolean;
  walkStarted: boolean;
  walkFinished: boolean;
  /** The walk's started_from (site-local YYYY-MM-DD), null before the walk starts. */
  walkStartedFrom: string | null;
  /** The walk's checked_from (site-local YYYY-MM-DD): every day from it up to walkStartedFrom is checked. */
  walkCheckedFrom: string | null;
  /** ISO time the walk finished, null while it runs. */
  walkFinishedAt: string | null;
  blockedBy: HistoryAccessBlocker | null;
}

/**
 * The share of the walk done, 0 to 0.99 with two decimals: the days from the checked-from day up to the
 * started-from day, over the days from the history start to the started-from day. Null when either day
 * is missing or there is nothing to walk.
 */
export function historyWalkProgress(input: Pick<HistoryAccessInput, 'historyStart' | 'walkStartedFrom' | 'walkCheckedFrom'>): number | null {
  const { historyStart, walkStartedFrom, walkCheckedFrom } = input;
  if (walkStartedFrom === null || walkCheckedFrom === null) return null;
  const started = Temporal.PlainDate.from(walkStartedFrom);
  const total = started.since(Temporal.PlainDate.from(historyStart), { largestUnit: 'days' }).days;
  if (total <= 0) return null;
  const done = started.since(Temporal.PlainDate.from(walkCheckedFrom), { largestUnit: 'days' }).days;
  const fraction = Math.min(Math.max(done / total, 0), 0.99);
  return Math.round(fraction * 100) / 100;
}

/** Pure rules for the access state. Order: covered, loading, then locked or available. */
export function resolveHistoryAccess(input: HistoryAccessInput): HistoryAccess {
  const { today, historyStart, loadedBack, activeDays, firstActiveOn, optedIn, walkStarted, walkFinished, walkFinishedAt, blockedBy } = input;
  const base = { activeDays, daysNeeded: FULL_HISTORY_DAYS_NEEDED, historyStart, loadedBack, progress: null, completedAt: null };

  const reachesStart = loadedBack !== null && Temporal.PlainDate.compare(loadedBack, historyStart) <= 0;
  if (walkFinished || reachesStart) {
    return { ...base, state: 'covered', availableOn: null, blockedBy: null, completedAt: walkFinished ? walkFinishedAt : null };
  }
  if (optedIn || walkStarted) {
    return { ...base, state: 'loading', availableOn: null, blockedBy, progress: historyWalkProgress(input) };
  }

  const daysMet = activeDays >= FULL_HISTORY_DAYS_NEEDED;
  const settleCutoff = Temporal.PlainDate.from(today).subtract({ days: FULL_HISTORY_SETTLE_DAYS });
  const settled = firstActiveOn !== null && Temporal.PlainDate.compare(firstActiveOn, settleCutoff) <= 0;
  if (!daysMet || !settled) {
    // The 14-day rule is what's missing once the days are met: give the date it lifts, whatever the blocker.
    // blockedBy is reported only once the site qualifies, so an unqualified site never names a fix.
    const availableOn = daysMet && firstActiveOn !== null
      ? Temporal.PlainDate.from(firstActiveOn).add({ days: FULL_HISTORY_SETTLE_DAYS }).toString()
      : null;
    return { ...base, state: 'locked', availableOn, blockedBy: null };
  }
  if (blockedBy !== null) return { ...base, state: 'locked', availableOn: null, blockedBy };
  return { ...base, state: 'available', availableOn: null, blockedBy: null };
}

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
