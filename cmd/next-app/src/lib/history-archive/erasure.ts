import { archiveBucket } from './local-archive';
import { archiveKeyPrefix } from './config';
import type { Pool, PoolClient } from 'pg';
import { assertBucketMatchesDatabase, DEV_KEY_PREFIX, isDevDatabase } from './bucket-guard';
import type { ArchiveObjectStore } from './object-store';

type Locator = { bucket: string; key: string };
type Manifest = {
  id: string; site_id: string; bucket: string | null; key_prefix: string;
  objects: Locator[]; attempts: number;
};

/** Called under the account transaction's site locks, only for homes left without members. */
export async function recordErasure(client: PoolClient, sites: string[]) {
  // Existing rows can be repointed without taking another FK lock on Site.
  await client.query('SELECT 1 FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[]) FOR UPDATE', [sites]);
  await client.query('SELECT 1 FROM "SiteDayYearFile" WHERE site_id = ANY($1::text[]) FOR UPDATE', [sites]);
  await client.query(`
    INSERT INTO "ArchiveErasure" (site_id, hardware_digest, alias_digests, bucket, key_prefix, objects)
    SELECT s.id, sha256(convert_to(NULLIF(btrim(s.tesla_hardware_id), ''), 'UTF8')),
      ARRAY(SELECT sha256(convert_to(m.tesla_energy_site_id, 'UTF8')) FROM "SiteMember" m
            WHERE m.site_id = s.id AND m.tesla_energy_site_id <> s.id),
      $2, $3, coalesce((
      SELECT jsonb_agg(to_jsonb(ref)) FROM (
        SELECT archive_bucket AS bucket, archive_object AS key FROM "EnergyDayArchive"
          WHERE site_id = s.id AND archive_object IS NOT NULL
        UNION
        SELECT bucket, object_key FROM "SiteDayYearFile" WHERE site_id = s.id
        UNION
        SELECT bucket, object_key FROM "ArchiveObjectTombstone"
          WHERE bucket = $2 AND starts_with(object_key, $3 || 'v1/' || s.id || '/')
      ) ref
    ), '[]'::jsonb)
    FROM "Site" s WHERE s.id = ANY($1::text[])`,
  [sites, archiveBucket(), archiveKeyPrefix()]);
}

/** Transfer the trigger's work atomically so a second queue cannot bypass the attempt cap. */
export async function transferTombstones(client: PoolClient, sites: string[]) {
  await client.query(`
    DELETE FROM "ArchiveObjectTombstone" t USING "ArchiveErasure" e,
      LATERAL jsonb_to_recordset(e.objects) AS ref(bucket text, key text)
    WHERE e.site_id = ANY($1::text[]) AND e.attempts = 0
      AND t.bucket = ref.bucket AND t.object_key = ref.key`, [sites]);
}

type Store = Pick<ArchiveObjectStore, 'bucket' | 'list' | 'head' | 'delete'>;

// Object keys must be unambiguous even if an HTTP transport normalizes dot segments.
function scopedKey(key: string, prefix: string) {
  return key.startsWith(prefix) && key.length > prefix.length &&
    !key.split('/').some(part => !part || part === '.' || part === '..' || /[%\\]/.test(part));
}

// An attempt is reserved before I/O. A crashed worker consumes its attempt and
// leaves an escalation and a retry time. A stale worker cannot certify a replay.
export async function attemptErasure(pool: Pool, id: string, store: Store | null) {
  const { rows: [job] } = await pool.query<Manifest>(`
    UPDATE "ArchiveErasure" SET attempts = attempts + 1,
      retry_at = CASE WHEN attempts < 2 THEN now() + interval '1 hour' END
    WHERE id = $1 AND verified_at IS NULL AND attempts < 3 AND retry_at <= now()
    RETURNING id, site_id, bucket, key_prefix, objects, attempts`, [id]);
  if (!job) return 'skipped';
  try {
    if (!store || store.bucket !== job.bucket || !job.site_id || job.site_id.includes('/') ||
        !scopedKey(job.key_prefix + 'v1/' + job.site_id, '')) {
      throw new Error('Invalid archive scope');
    }
    await assertBucketMatchesDatabase(pool, store, job.key_prefix);
    const prefix = job.key_prefix + 'v1/' + job.site_id + '/';
    // Dev copies retain their original day keys. Never list outside the configured
    // prefix or expand the exception beyond explicitly recorded keys for this home.
    const copiedPrefix = job.key_prefix === DEV_KEY_PREFIX && await isDevDatabase(pool)
      ? 'v1/' + job.site_id + '/' : null;
    const keys = new Set<string>();
    for (const { bucket, key } of job.objects) {
      if (bucket !== store.bucket || !(scopedKey(key, prefix) || (copiedPrefix && scopedKey(key, copiedPrefix)))) throw new Error('Unexpected locator');
      keys.add(key);
    }
    for await (const key of store.list(prefix, { requireErasureEvidence: true })) {
      if (!scopedKey(key, prefix)) throw new Error('Unexpected listing');
      keys.add(key);
    }

    // Persist orphans too before deleting anything. Never follow a key into another home.
    const unreferenced = `
        AND NOT EXISTS (SELECT FROM "Site" WHERE id = $4)
        AND NOT EXISTS (SELECT FROM "EnergyDayArchive" WHERE archive_bucket = $5 AND archive_object = ANY($6::text[]))
        AND NOT EXISTS (SELECT FROM "SiteDayYearFile" WHERE bucket = $5 AND object_key = ANY($6::text[]))`;
    const scope = [job.site_id, store.bucket, [...keys]];
    const saved = await pool.query(`
      UPDATE "ArchiveErasure" SET objects = $3::jsonb
      WHERE id = $1 AND attempts = $2 AND verified_at IS NULL
        AND site_id = $4 AND bucket = $5 ${unreferenced}`,
    [id, job.attempts, JSON.stringify([...keys].map(key => ({ bucket: store.bucket, key }))), ...scope]);
    if (!saved.rowCount) throw new Error('Archive still referenced');

    // An overdue retry must not verify and release the home while an older
    // worker can still delete keys. Keep the durable reservation outside this lock.
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const current = await client.query(`
        SELECT 1 FROM "ArchiveErasure" WHERE id = $1 AND attempts = $2
          AND verified_at IS NULL FOR UPDATE`, [id, job.attempts]);
      if (!current.rowCount) {
        await client.query('ROLLBACK');
        return 'skipped';
      }
      // A reservation may wait behind another worker. Check the locked case
      // and ownership again in a fresh snapshot before any irreversible I/O.
      const owned = await client.query(`
        SELECT 1 FROM "ArchiveErasure" WHERE id = $1 AND attempts = $2
          AND key_prefix = $3 AND site_id = $4 AND bucket = $5 AND verified_at IS NULL
          ${unreferenced}`, [id, job.attempts, job.key_prefix, ...scope]);
      if (!owned.rowCount) throw new Error('Archive ownership changed');
      for (const key of keys) await store.delete(key);
      for (const key of keys) {
        if (await store.head(key) !== null) throw new Error('Object still present');
      }
      const remaining = await store.list(prefix, { requireErasureEvidence: true })[Symbol.asyncIterator]().next();
      if (!remaining.done) throw new Error('Prefix still populated');
      const result = await client.query<{ late: boolean }>(`
        UPDATE "ArchiveErasure" SET verified_at = clock_timestamp(), checked_count = $3,
          site_id = NULL, hardware_digest = NULL, alias_digests = NULL, bucket = NULL, key_prefix = NULL, objects = NULL, retry_at = NULL
        WHERE id = $1 AND attempts = $2 AND verified_at IS NULL
          AND site_id = $4 AND bucket = $5 ${unreferenced}
        RETURNING verified_at > verify_by AS late`, [id, job.attempts, keys.size, ...scope]);
      if (!result.rowCount) throw new Error('Archive proof invalidated');
      await client.query('COMMIT');
      return result.rows[0].late ? 'verified-late' : 'verified';
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  } catch {
    await pool.query(`
      UPDATE "ArchiveErasure" SET escalate_at = least(escalate_at, now())
      WHERE id = $1 AND attempts = $2 AND verified_at IS NULL`, [id, job.attempts]);
    return 'escalate';
  }
}
