import type { Pool } from 'pg';
import { historyWalkDataSql, historyWalkOptedInSql } from '@/features/full-history/server/walk-sql';
import { siteConnectionUserSql } from '../site-outage-sql';
import { isDevDatabase } from './bucket-guard';

import { usableTeslaConnectionSql } from '../tesla-refresh-outcome';
import { setHistoryBackfillFrom, setUserHistoryRetryAfter, historyRetryDueSql } from '../history-maintenance';

export interface BackfillSite {
  siteId: string;
  timezone: string;
  installed: Date;
  backfillFrom: Date | null;
  connectionUserId: string;
  /** Site-local date the walk has covered down to; null before the first run. */
  checkedFrom: string | null;
  /** Site-local date the walk started from (its first cursor); a revisit goes back here. */
  startedFrom: string | null;
  failures: number;
  revisits: number;
}

export type BackfillOutcome =
  | 'advanced' | 'finished' | 'finished-unverified' | 'revisit' | 'partial' | 'busy' | 'no-tokens' | 'rate-limited'
  | 'failed' | 'skipped-stuck';

export interface BackfillProgress {
  checkedFrom: string;
  startedFrom: string;
  failures: number;
  revisits: number;
  nextAttemptAt: Date | null;
  outcome: BackfillOutcome;
  finished: boolean;
  now: Date;
}

/** The SQL side, one implementation per database (`createBackfillStore`); faked in unit tests. */
export interface BackfillStore {
  isDevDatabase(): Promise<boolean>;
  databaseBytes(): Promise<number>;
  /** Days with an inline payload that ended before the archive's 14-day settled window. */
  inlineBacklogDays(now: Date): Promise<number>;
  findSites(now: Date, opts: { limit: number; siteIds: string[] | null }): Promise<BackfillSite[]>;
  /** The site's oldest day record holding samples. */
  oldestDataDay(siteId: string): Promise<Date | null>;
  /** Day records in [start, end): all of them, and those Tesla answered as empty. */
  dayCounts(siteId: string, start: Date, end: Date): Promise<{ records: number; empty: number }>;
  saveProgress(siteId: string, progress: BackfillProgress): Promise<void>;
  /** Move `Site.history_backfill_from` later (never earlier). */
  recordHistoryStart(siteId: string, from: Date): Promise<void>;
  setUserRetryAfter(userId: string, retryAt: Date): Promise<void>;
}

/** Postgres implementation of the backfill's SQL. */
export function createBackfillStore(pool: Pick<Pool, 'query'>): BackfillStore {
  return {
    isDevDatabase: () => isDevDatabase(pool),
    async databaseBytes() {
      const { rows } = await pool.query<{ bytes: string }>('SELECT pg_database_size(current_database())::text AS bytes');
      return Number(rows[0]?.bytes ?? 0);
    },
    async inlineBacklogDays(now) {
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM "EnergyDayArchive"
         WHERE payload IS NOT NULL AND day_end < $1::timestamptz - interval '14 days'`,
        [now],
      );
      return rows[0]?.n ?? 0;
    },
    async findSites(now, { limit, siteIds }) {
      const { rows } = await pool.query<{
        id: string; timezone: string; installed: Date; history_backfill_from: Date | null; connection_user_id: string;
        checked_from: string | null; started_from: string | null; failures: number | null; revisits: number | null;
      }>(
        `SELECT s.id, s.timezone, s.installed, s.history_backfill_from, u.id AS connection_user_id,
                b.checked_from::text AS checked_from, b.started_from::text AS started_from, b.failures, b.revisits
         FROM "Site" s
         JOIN "User" u ON u.id = ${siteConnectionUserSql()}
         LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
         WHERE b.finished_at IS NULL
           AND (b.next_attempt_at IS NULL OR b.next_attempt_at <= $1)
           AND ${usableTeslaConnectionSql()}
           AND ${historyRetryDueSql('$1')}
           AND ($3::text[] IS NULL OR s.id = ANY($3::text[]))
           AND ${historyWalkDataSql()}
           AND ${historyWalkOptedInSql()}
         ORDER BY b.last_run_at NULLS FIRST, s.id
         LIMIT $2`,
        [now, limit, siteIds],
      );
      return rows.map(r => ({
        siteId: r.id, timezone: r.timezone, installed: new Date(r.installed),
        backfillFrom: r.history_backfill_from ? new Date(r.history_backfill_from) : null,
        connectionUserId: r.connection_user_id, checkedFrom: r.checked_from, startedFrom: r.started_from,
        failures: r.failures ?? 0, revisits: r.revisits ?? 0,
      }));
    },
    async oldestDataDay(siteId) {
      const { rows } = await pool.query<{ day: Date | null }>(
        `SELECT min(day_start) AS day FROM "EnergyDayArchive" WHERE site_id = $1 AND status IS DISTINCT FROM 'empty'`,
        [siteId],
      );
      return rows[0]?.day ? new Date(rows[0].day) : null;
    },
    async dayCounts(siteId, start, end) {
      const { rows } = await pool.query<{ records: number; empty: number }>(
        `SELECT count(*)::int AS records, count(*) FILTER (WHERE status = 'empty')::int AS empty
         FROM "EnergyDayArchive" WHERE site_id = $1 AND day_start >= $2 AND day_start < $3`,
        [siteId, start, end],
      );
      return { records: rows[0]?.records ?? 0, empty: rows[0]?.empty ?? 0 };
    },
    async saveProgress(siteId, p) {
      await pool.query(
        `INSERT INTO "SiteHistoryBackfill" (site_id, checked_from, started_from, finished_at, next_attempt_at, failures, revisits,
           last_run_at, last_outcome)
         VALUES ($1, $2::date, $3::date, CASE WHEN $4 THEN $8::timestamptz END, $5, $6, $7, $8, $9)
         ON CONFLICT (site_id) DO UPDATE SET checked_from = EXCLUDED.checked_from, started_from = EXCLUDED.started_from,
           finished_at = EXCLUDED.finished_at, next_attempt_at = EXCLUDED.next_attempt_at, failures = EXCLUDED.failures,
           revisits = EXCLUDED.revisits, last_run_at = EXCLUDED.last_run_at, last_outcome = EXCLUDED.last_outcome`,
        [siteId, p.checkedFrom, p.startedFrom, p.finished, p.nextAttemptAt, p.failures, p.revisits, p.now, p.outcome],
      );
    },
    recordHistoryStart: (siteId, from) => setHistoryBackfillFrom(pool, siteId, from),
    setUserRetryAfter: (userId, retryAt) => setUserHistoryRetryAfter(pool, userId, retryAt),
  };
}
