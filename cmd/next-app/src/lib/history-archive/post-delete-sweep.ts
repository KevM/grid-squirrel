import { attemptErasure } from './erasure';
import { pool } from '../db';
import { logEvent } from '../observability';
import { assertBucketMatchesDatabase } from './bucket-guard';
import { archiveKeyPrefix, objectStoreFromEnv } from './config';
import type { ArchiveObjectStore } from './object-store';
import { sweepTombstones } from './sweep-tombstones';

/**
 * Deletes every object under a deleted site's key prefix in this bucket (tombstoned or not), then
 * any tombstones for those keys. Returns the number of objects deleted.
 */
export async function purgeSiteObjects(
  deps: { pool: Pick<typeof pool, 'connect'>; objects: ArchiveObjectStore; prefix: string },
  siteIds: string[],
): Promise<number> {
  const { objects } = deps;
  let deleted = 0;
  for (const siteId of siteIds) {
    if (!siteId || siteId.includes('/')) throw new Error('Invalid archive scope');
    const client = await deps.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtext('archive-orphan'), hashtext($1))", [siteId]);
      const claimed = await client.query(`
        SELECT 1 FROM "Site" WHERE id = $1
        UNION ALL SELECT 1 FROM "ArchiveErasure" WHERE site_id = $1 AND verified_at IS NULL`, [siteId]);
      if (!claimed.rowCount) {
        const prefix = `${deps.prefix}v1/${siteId}/`;
        const keys: string[] = [];
        for await (const key of objects.list(prefix)) {
          if (!key.startsWith(prefix)) throw new Error('Unexpected archive listing');
          keys.push(key);
        }
        for (const key of keys) await objects.delete(key);
        if (keys.length) await client.query(
          'DELETE FROM "ArchiveObjectTombstone" WHERE bucket = $1 AND object_key = ANY($2::text[])',
          [objects.bucket, keys],
        );
        deleted += keys.length;
      }
      await client.query('COMMIT');
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }
  return deleted;
}

/**
 * Best-effort removal of archive objects freed by a committed account/site deletion: the
 * `delete_now` tombstones, plus every object left under each deleted site's key prefix
 * (unreferenced objects the trigger never tombstoned, such as orphans of a failed archive run).
 * Skips silently when R2 is not configured, and aborts (logged) when the bucket does not match this database; failures are logged and never thrown (the daily
 * sweep retries the remaining tombstones).
 */
export async function sweepAfterDeletion(deletedSiteIds: string[] = []): Promise<void> {
  const objects = objectStoreFromEnv();
  if (!objects) return;
  try {
    await assertBucketMatchesDatabase(pool, objects, archiveKeyPrefix());
  } catch (error) {
    logEvent('warn', 'history-archive.post-delete-sweep.bucket-mismatch', { error });
    return;
  }
  try {
    const result = await sweepTombstones({ pool, objects }, { now: new Date(), onlyDeleteNow: true, limit: 500 });
    logEvent('info', 'history-archive.post-delete-sweep', result);
  } catch (error) {
    logEvent('warn', 'history-archive.post-delete-sweep.failed', { error });
  }
  if (deletedSiteIds.length === 0) return;
  try {
    const purged = await purgeSiteObjects({ pool, objects, prefix: archiveKeyPrefix() }, deletedSiteIds);
    logEvent('info', 'history-archive.site-purge', { siteIds: deletedSiteIds, purged });
  } catch (error) {
    logEvent('warn', 'history-archive.site-purge.failed', { error });
  }
}

/** Account deletion has its own manifest. Only start new work here, never schedule retries. */
export async function verifyAfterAccountDeletion(siteIds: string[]) {
  const jobs = await pool.query<{ id: string }>(
    'SELECT id FROM "ArchiveErasure" WHERE site_id = ANY($1::text[]) AND attempts = 0', [siteIds],
  );
  const store = objectStoreFromEnv();
  for (const { id } of jobs.rows) {
    const outcome = await attemptErasure(pool, id, store);
    if (outcome === 'escalate') {
      logEvent('error', 'history-archive.erasure.blocked', { escalateWithinBusinessDays: 1 });
    } else if (outcome === 'verified-late') {
      logEvent('error', 'history-archive.erasure.verified-late', {});
    } else if (outcome === 'verified') {
      logEvent('info', 'history-archive.erasure.verified', {});
    }
  }
}
