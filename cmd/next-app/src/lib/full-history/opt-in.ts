import type { Pool } from 'pg';
import { logEvent } from '../observability';
import { readHistoryAccess } from './history-access';
import type { HistoryAccess } from './history-access-contract';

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
