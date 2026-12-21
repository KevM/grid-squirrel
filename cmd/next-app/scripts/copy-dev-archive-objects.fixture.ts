// Legacy algorithm retained for synthetic fixture tests only. Raw day and
// settled-year objects cannot be published or swept in the shared beta bucket.
import { DEV_KEY_PREFIX } from '../src/lib/history-archive/bucket-guard';
import { YEAR_FILE_CONTENT_TYPE } from '../src/lib/history-archive/day-year-files';
import { MemoryObjectStore } from '../src/lib/history-archive/memory-object-store';
import type { ArchiveObjectStore } from '../src/lib/history-archive/object-store';

type Query = (sql: string, params?: unknown[]) => Promise<{ rows: import('pg').QueryResultRow[]; rowCount?: number | null }>;

export interface CopyDevArchiveResult {
  copied: number;
  alreadyPresent: number;
  rewrittenRows: number;
  droppedTombstones: number;
  yearFilesCopied: number;
  yearFilesAlreadyPresent: number;
  yearFileRowsRewritten: number;
  /** Copied rows whose object prod no longer has. */
  yearFileRowsDropped: number;
  swept: number;
}

type YearFileCounts = Pick<CopyDevArchiveResult,
  'yearFilesCopied' | 'yearFilesAlreadyPresent' | 'yearFileRowsRewritten' | 'yearFileRowsDropped'>;

/** Copies `key` from prod to dev unless dev already holds it; never overwrites. False when prod lacks it. */
async function copyObject(prod: ArchiveObjectStore, dev: ArchiveObjectStore, key: string, devKey: string,
    contentType?: string): Promise<'copied' | 'present' | 'missing'> {
  const head = await prod.head(key);
  if (!head) return 'missing';
  const existing = await dev.head(devKey);
  if (existing) {
    // Never overwrite: a same-named object of another size is not the object the rows point at.
    if (existing.size !== head.size) {
      throw new Error(`Dev object ${devKey} already exists with size ${existing.size}, but prod has ${head.size}; refusing to overwrite`);
    }
    return 'present';
  }
  await dev.put(devKey, await prod.getRange(key, 0, head.size), contentType ? { contentType } : undefined);
  return 'copied';
}

/**
 * Settled-year day files: copy each prod-bucket row's object to `{devPrefix}{key}` (the folder Dev's
 * manifest route checks), then repoint the row, replacing any Dev row for the same year. Keys are
 * content-addressed, so the bytes and the row's digest stay valid. A row whose prod object is gone is
 * deleted. Each row moves only after its object is in the dev bucket.
 */
async function copyYearFiles(query: Query, prod: ArchiveObjectStore, dev: ArchiveObjectStore,
    devPrefix: string): Promise<YearFileCounts> {
  const counts: YearFileCounts = { yearFilesCopied: 0, yearFilesAlreadyPresent: 0, yearFileRowsRewritten: 0, yearFileRowsDropped: 0 };
  const { rows } = await query(`SELECT site_id, year, object_key FROM "SiteDayYearFile" WHERE bucket = $1`, [prod.bucket]);
  for (const { site_id: siteId, year, object_key: key } of rows as { site_id: string; year: number; object_key: string }[]) {
    const devKey = key.startsWith(devPrefix) ? key : `${devPrefix}${key}`;
    const outcome = await copyObject(prod, dev, key, devKey, YEAR_FILE_CONTENT_TYPE);
    if (outcome === 'missing') {
      const dropped = await query(`DELETE FROM "SiteDayYearFile" WHERE site_id = $1 AND year = $2 AND bucket = $3`, [siteId, year, prod.bucket]);
      counts.yearFileRowsDropped += dropped.rowCount ?? 0;
      continue;
    }
    if (outcome === 'copied') counts.yearFilesCopied++;
    else counts.yearFilesAlreadyPresent++;
    await query(`DELETE FROM "SiteDayYearFile" WHERE site_id = $1 AND year = $2 AND bucket = $3`, [siteId, year, dev.bucket]);
    const moved = await query(
      `UPDATE "SiteDayYearFile" SET bucket = $1, object_key = $2 WHERE site_id = $3 AND year = $4 AND bucket = $5`,
      [dev.bucket, devKey, siteId, year, prod.bucket]);
    counts.yearFileRowsRewritten += moved.rowCount ?? 0;
  }
  return counts;
}

export async function copyDevArchiveObjects(deps: {
  query: Query;
  prod: ArchiveObjectStore;
  dev: ArchiveObjectStore;
  /** Dev's archive key prefix (`bucket-guard` requires `dev/`); year files are copied under it. */
  devPrefix?: string;
}): Promise<CopyDevArchiveResult> {
  const { query, prod, dev } = deps;
  if (!(prod instanceof MemoryObjectStore) || !(dev instanceof MemoryObjectStore)) {
    throw new Error('Raw archive copying is restricted to in-memory fixtures');
  }
  const devPrefix = deps.devPrefix ?? DEV_KEY_PREFIX;
  if (prod.bucket === dev.bucket) {
    throw new Error(`Refusing to run: prod and dev buckets are the same (${prod.bucket})`);
  }

  // 1. Objects the copied rows reference in the prod bucket. Every one is copied
  // before any row is repointed, so a failure leaves rows on the prod bucket.
  const { rows: objects } = await query(
    `SELECT DISTINCT archive_object FROM "EnergyDayArchive" WHERE archive_bucket = $1 AND archive_object IS NOT NULL`,
    [prod.bucket],
  );
  let copied = 0;
  let alreadyPresent = 0;
  for (const { archive_object: key } of objects as { archive_object: string }[]) {
    const outcome = await copyObject(prod, dev, key, key);
    if (outcome === 'missing') throw new Error(`Prod object ${key} is referenced by a copied row but missing from ${prod.bucket}`);
    if (outcome === 'copied') copied++;
    else alreadyPresent++;
  }

  // 2. Repoint the rows at the dev bucket.
  const update = await query(
    `UPDATE "EnergyDayArchive" SET archive_bucket = $1 WHERE archive_bucket = $2`,
    [dev.bucket, prod.bucket],
  );
  const rewrittenRows = update.rowCount ?? 0;

  // 3. Drop every tombstone outside the dev bucket: prod's own deletion queue came over with the
  // data, and the repoint above tombstoned each old prod-bucket name. Dev's sweep only touches
  // its own bucket, but no Dev row should ever ask for a prod object to be deleted.
  const dropped = await query(`DELETE FROM "ArchiveObjectTombstone" WHERE bucket <> $1`, [dev.bucket]);
  const droppedTombstones = dropped.rowCount ?? 0;

  // 4. Settled-year day files, when the table exists.
  const { rows: yearFileTable } = await query(`SELECT to_regclass('public."SiteDayYearFile"') IS NOT NULL AS present`);
  const hasYearFiles = yearFileTable[0]?.present === true;
  const yearFileCounts: YearFileCounts = hasYearFiles
    ? await copyYearFiles(query, prod, dev, devPrefix)
    : { yearFilesCopied: 0, yearFilesAlreadyPresent: 0, yearFileRowsRewritten: 0, yearFileRowsDropped: 0 };

  // 5. Sweep: delete every dev key no Dev row references, `dev/` keys included
  // (the Dev app's own objects from before this copy replaced its rows).
  const { rows: referencedRows } = await query(
    `SELECT DISTINCT archive_object FROM "EnergyDayArchive" WHERE archive_bucket = $1 AND archive_object IS NOT NULL`,
    [dev.bucket],
  );
  const referenced = new Set((referencedRows as { archive_object: string }[]).map((r) => r.archive_object));
  // Settled-year day files (SiteDayYearFile, once that table exists) are references too: the ones just
  // repointed, and any Dev builds while this step runs. Rows naming prod's bucket protect nothing here.
  if (hasYearFiles) {
    const { rows: yearFiles } = await query(`SELECT object_key FROM "SiteDayYearFile" WHERE bucket = $1`, [dev.bucket]);
    for (const { object_key: key } of yearFiles as { object_key: string }[]) referenced.add(key);
  }
  const stale: string[] = [];
  for await (const key of dev.list('')) if (!referenced.has(key)) stale.push(key);
  for (const key of stale) await dev.delete(key);

  return { copied, alreadyPresent, rewrittenRows, droppedTombstones, ...yearFileCounts, swept: stale.length };
}
