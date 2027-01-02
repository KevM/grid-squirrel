import type { Pool, PoolClient } from 'pg';
import { tryRollback } from '../pg-transaction';
import { checksumHexSql } from '../history-archive/checksum-columns';
import { HAS_SAMPLES_SQL } from './day-sql';

/** Where an archived day's payload lives in the object store. */
export interface ArchivePointer { bucket: string; object: string; offset: number; length: number }
/** The site's writer lock is held by a day write, re-attribution or maintenance run; retry later. */
export class ArchiveBusyError extends Error {
    constructor(siteId: string) {
        super(`Archive writer lock busy for site ${siteId}`);
        this.name = 'ArchiveBusyError';
    }
}
/** A non-empty day with its payload in hand (stored inline or fetched from its object). */
export interface MonthArchiveDay { dayStart: Date; revision: string; payload: Buffer; payloadChecksum: string; pointer: ArchivePointer | null }

export class ArchiveLifecycle {
    constructor(
        private readonly pool: Pool,
        private readonly beginMutation: (client: PoolClient, siteId: string) => Promise<boolean>,
        private readonly discardAfterMutation: boolean,
    ) {}

    /**
     * Points days at their packed object and drops the inline payload and the latest-sample projection
     * (an archived day is settled; the latest readers decode its payload if they ever reach it). A day whose revision changed
     * since it was packed is skipped and keeps its payload. Throws ArchiveBusyError when the site's writer lock is held.
     */
    async attachArchivePointers(siteId: string, entries: Array<{ dayStart: Date; revision: string; pointer: ArchivePointer }>): Promise<{ attached: number; skipped: number }> {
        if (!entries.length) return { attached: 0, skipped: 0 };
        const client = await this.pool.connect();
        try {
            if (!await this.beginMutation(client, siteId)) throw new ArchiveBusyError(siteId);
            let attached = 0;
            for (const e of entries) {
                const result = await client.query(
                    `UPDATE "EnergyDayArchive" SET payload=NULL,archive_bucket=$4,archive_object=$5,archive_offset=$6,archive_length=$7,
                        latest_metadata=NULL,latest_checksum_bin=NULL
                     WHERE site_id=$1 AND day_start=$2 AND revision=$3 AND ${HAS_SAMPLES_SQL()} AND ${checksumHexSql('payload_checksum')} IS NOT NULL`,
                    [siteId, e.dayStart, e.revision, e.pointer.bucket, e.pointer.object, e.pointer.offset, e.pointer.length]);
                attached += result.rowCount ?? 0;
            }
            await client.query('COMMIT');
            return { attached, skipped: entries.length - attached };
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release(this.discardAfterMutation);
        }
    }

    // Upload and cleanup serialize by object key. Neither holds the day writer lock.
    private async withObjectTransaction(work: (client: PoolClient) => Promise<void>): Promise<void> {
        const client = await this.pool.connect();
        let discard = false;
        try {
            await client.query('BEGIN');
            await work(client);
            await client.query('COMMIT');
        } catch (error) {
            discard = !await tryRollback(client);
            throw error;
        } finally {
            client.release(discard);
        }
    }

    /** Account deletion must see the completed upload in its final prefix scan. */
    async withLiveArchiveSite(siteId: string, days: MonthArchiveDay[], bucket: string, plainKey: string,
        upload: (queued: boolean) => Promise<void>): Promise<void> {
        await this.withObjectTransaction(async client => {
            const live = await client.query('SELECT 1 FROM "Site" WHERE id=$1 FOR KEY SHARE', [siteId]);
            if (!live.rowCount) throw new Error('Archive home no longer available');
            // A verified deletion can free this Tesla ID between packing and locking.
            // Newly imported days have fresh revision UUIDs even for identical samples.
            const matching = await client.query(`
                SELECT 1 FROM "EnergyDayArchive" a
                JOIN unnest($2::timestamptz[], $3::uuid[]) AS packed(day_start, revision)
                  USING (day_start, revision)
                WHERE a.site_id = $1`, [siteId, days.map(d => d.dayStart), days.map(d => d.revision)]);
            if (matching.rowCount !== days.length) throw new ArchiveBusyError(siteId);
            // Serialize the missing-site check in late cleanup with plain key reuse.
            await this.lockArchiveKey(client, bucket, plainKey);
            const queued = await client.query(
                'SELECT 1 FROM "ArchiveObjectTombstone" WHERE bucket=$1 AND object_key=$2', [bucket, plainKey]);
            await upload(!!queued.rowCount);
        });
    }

    private async lockArchiveKey(client: PoolClient, bucket: string, key: string) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('archive-upload'), hashtext($1))", [bucket + '/' + key]);
    }

    async tombstoneObject(bucket: string, objectKey: string, siteId: string): Promise<void> {
        await this.withObjectTransaction(async client => {
            await this.lockArchiveKey(client, bucket, objectKey);
            await client.query(
                `INSERT INTO "ArchiveObjectTombstone" (bucket,object_key,delete_now)
                 VALUES ($1,$2,NOT EXISTS (SELECT 1 FROM "Site" WHERE id=$3 FOR KEY SHARE))
                 ON CONFLICT (bucket,object_key) DO UPDATE
                    SET delete_now = "ArchiveObjectTombstone".delete_now OR EXCLUDED.delete_now`,
                [bucket, objectKey, siteId]);
        });
    }
}
