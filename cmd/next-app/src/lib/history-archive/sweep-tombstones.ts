import type { Pool } from 'pg';
import type { ArchiveObjectStore } from './object-store';

export const TOMBSTONE_DELAY_DAYS = 90;

/**
 * Deletes R2 objects no EnergyDayArchive row references any more: tombstones flagged
 * `delete_now` (account deletion) at once, others once they are TOMBSTONE_DELAY_DAYS old.
 * Only the store's own bucket is touched. References are re-checked in SQL right before
 * each delete, so an object that became referenced again is kept and its tombstone cleared.
 * The object goes first, then the tombstone: a crash in between leaves a tombstone to retry.
 */
export async function sweepTombstones(
  deps: { pool: Pool; objects: ArchiveObjectStore },
  opts: { now: Date; onlyDeleteNow?: boolean; limit: number },
): Promise<{ deleted: number; skipped: number }> {
  const { pool, objects } = deps;
  const cutoff = new Date(opts.now.getTime() - TOMBSTONE_DELAY_DAYS * 86_400_000);
  const { rows } = await pool.query<{ object_key: string }>(
    `SELECT object_key FROM "ArchiveObjectTombstone"
     WHERE bucket = $1 AND (delete_now OR ($2::boolean = false AND unreferenced_at < $3))
     ORDER BY unreferenced_at, object_key
     LIMIT $4`,
    [objects.bucket, opts.onlyDeleteNow === true, cutoff, opts.limit],
  );

  let deleted = 0;
  let skipped = 0;
  for (const { object_key: key } of rows) {
    // The initial list is only a hint. Hold ownership through the object delete
    // so a manifest transfer either wins first or waits for this attempt.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const claim = await client.query(
        `SELECT 1 FROM "ArchiveObjectTombstone" WHERE bucket = $1 AND object_key = $2
           AND (delete_now OR ($3::boolean = false AND unreferenced_at < $4))
         FOR UPDATE SKIP LOCKED`,
        [objects.bucket, key, opts.onlyDeleteNow === true, cutoff],
      );
      if (!claim.rowCount) {
        await client.query('ROLLBACK');
        skipped++;
        continue;
      }
      const referenced = await client.query(
        `SELECT 1 FROM "EnergyDayArchive" WHERE archive_bucket = $1 AND archive_object = $2 LIMIT 1`,
        [objects.bucket, key],
      );
      if (!referenced.rowCount) await objects.delete(key);
      await client.query('DELETE FROM "ArchiveObjectTombstone" WHERE bucket = $1 AND object_key = $2',
        [objects.bucket, key]);
      await client.query('COMMIT');
      if (referenced.rowCount) skipped++;
      else deleted++;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  return { deleted, skipped };
}
