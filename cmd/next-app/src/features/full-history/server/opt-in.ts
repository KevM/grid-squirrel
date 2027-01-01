import type { Pool } from 'pg';
import { logEvent } from '@/lib/observability';
import { readHistoryAccess } from './history-access';
import type { HistoryAccess } from '../contracts/history-access-contract';
import { historyWalkOptedInSql } from './walk-sql';

/**
 * Opts a site into its full history. Only the `available` state moves: any other state returns its
 * current access unchanged, so a retry (or a stale offer) is harmless. The opt-in time is set once;
 * the log line is written only when this call set it.
 */
export async function optInFullHistory(db: Pick<Pool, 'query'>, siteId: string, now: Date): Promise<HistoryAccess | null> {
  const access = await readHistoryAccess(db, siteId, now);
  if (access?.state !== 'available') return access;

  const res = await db.query(
    `UPDATE "Site" SET history_opted_in_at = $2 WHERE id = $1 AND history_opted_in_at IS NULL`,
    [siteId, now],
  );
  if ((res.rowCount ?? 0) > 0) {
    logEvent('info', 'site.history.opted-in', { siteId, activeDays: access.activeDays });
  }
  return readHistoryAccess(db, siteId, now);
}

/**
 * Whether a site may load history older than the free fill year: it opted in, or its walk already
 * started (the same rule the walk itself uses, so a walk under way is never cut off).
 */
export async function isFullHistoryEnabled(db: Pick<Pool, 'query'>, siteId: string): Promise<boolean> {
  const { rows } = await db.query<{ enabled: boolean }>(
    `SELECT ${historyWalkOptedInSql('s', 'b')} AS enabled
       FROM "Site" s LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
      WHERE s.id = $1`,
    [siteId],
  );
  return rows[0]?.enabled === true;
}
