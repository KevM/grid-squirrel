/** Day-record persistence (`EnergyDayArchive` + `EnergyDaySummary`): the only energy history store. */
import { deepStrictEqual } from 'node:assert';
import { createHash,randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import type { Tariff } from '../db-types';
import { addDaysInSiteTimezone, getSiteMidnight } from '../date-utils';
import {
  decodeDaySamples,
  encodeDaySamples,
  toSample,
  type DayArchive,
  type DayRollup,
  type EnergySample,
} from './compact-energy';
import { buildLatestMetadata, type LatestMetadata } from './compact-latest-metadata';
import { buildDayMetadataV3, type SummarizedHistoryDay } from './compact-day-metadata';
import {
  dayStatus,
  deriveDayAttribution,
  type DayAttribution,
  type DayRecordStatus,
  type DayStatus,
} from './day-attribution';
import { Schedule } from '../schedule';
import { beginTransaction } from '../pg-transaction';
import { ArchiveReadError, type ArchiveObjectStore } from '../history-archive/object-store';
import { objectStoreFromEnv } from '../history-archive/config';
import { checksumHexSql } from '../history-archive/checksum-columns';
import { POINTER_COLUMNS_SQL, resolveArchivedPayloads, type PointerColumns } from '../history-archive/payload-resolver';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';
import { siteLocalDateString } from '@/lib/calendar-day';
import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';
import { invalidateCycleRollupCache } from '../cycle-rollup-cache';
import { invalidateClosedDayDerivedCaches } from './closed-day-cache';
import { DAY_ATTRIBUTION_SQL, HAS_SAMPLES_SQL } from './day-sql';
import { type DetailArchiveRecord, decodeSamples, detailColumns, hasPayload } from './archive-detail';
import { HistoryReads } from './history-reads';

export type { DayVersion, SolarHistoryDay, EnergyHistoryDay, EnergyHistorySample } from './history-reads';

/**
 * `superseded`: the stored record came from a newer (or the same) fetch and was kept.
 * `checked-empty`: Tesla answered with no samples for a day with nothing stored; recorded as an `empty` day record.
 * `empty`: Tesla answered with no samples for a day that has a record, which were kept.
 */
export interface DayWriteResult { status:'busy'|'empty'|'checked-empty'|'written'|'unchanged'|'superseded'; revision?:string; attributionComplete?:boolean; dayStatus?:DayStatus }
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
export interface ReattributeArchiveChunkParams {
    siteId: string;
    timezone: string;
    candidates: Array<{ dayStart: Date; dayEnd: Date; tariffs: Tariff[] }>;
    now?: Date;
    checkpoint: (client: PoolClient) => Promise<boolean>;
}
export interface ReattributeArchiveChunkResult {
    status: 'committed' | 'busy' | 'superseded';
    rewrittenDays: number;
}
type PreparedDay={archive:DayArchive;summaries:DayRollup[];attributionComplete:boolean;metadata:SummarizedHistoryDay;payloadChecksum:string;
    latest:{data:LatestMetadata;checksum:string};record:{attribution:DayAttribution;status:DayStatus;fetchedAt:Date}};

export class CompactHistoryStore extends HistoryReads {
    constructor(
        pool: Pool,
        private readonly transactionTimeoutMs?: number,
        private readonly mutationGuard?: (client: PoolClient) => Promise<void>,
        objectStore: ArchiveObjectStore | null = objectStoreFromEnv(),
    ) {
        super(pool, objectStore);
        if(transactionTimeoutMs!==undefined&&(!Number.isInteger(transactionTimeoutMs)||transactionTimeoutMs<1||transactionTimeoutMs>15000))throw new Error('Invalid archive transaction budget');
    }
    private async boundTransaction(client:PoolClient):Promise<void> {
        if(this.transactionTimeoutMs!==undefined) {
            // A transaction timeout terminates the backend. Consume its asynchronous
            // connection error as well as the query rejection; destroy on release.
            client.on('error',()=>undefined);
            await client.query("SELECT set_config('transaction_timeout',$1,true)",[`${this.transactionTimeoutMs}ms`]);
        }
    }

    private async claimMutation(client:PoolClient,siteId:string):Promise<boolean> {
        const global=await client.query<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock_shared(hashtextextended('compact-energy-maintenance',0)) AS acquired");
        if(!global.rows[0].acquired)return false;
        return (await client.query<{acquired:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('compact-energy:'||$1::text,0)) AS acquired",[siteId])).rows[0].acquired;
    }

    /**
     * Write one site-local day, today included, straight from a Tesla fetch as the
     * only copy (format 2: samples, plus a segment timeline from the site's current
     * tariff). No raw rows are written or read back, so it costs no read egress.
     * A newer fetch replaces changed content. An identical answer updates
     * finality without replacing samples, and an older answer is superseded.
     */
    async writeDay(siteId:string,start:Date,samples:EnergySample[],fetchedAt:Date,now=new Date()):Promise<DayWriteResult> {
        const client=await this.pool.connect();
        try {
            await beginTransaction(client,'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if(!await this.claimMutation(client,siteId)) {await client.query('ROLLBACK');return {status:'busy'};}
            // The owner's last Tesla access restore restarts the gap-heal window for status.
            const site=(await client.query<{timezone:string;auth_restored_at:Date|null}>(
                `SELECT s.timezone,${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()} WHERE s.id=$1`,[siteId])).rows[0];
            const timezone=site?.timezone;
            if(!timezone||!Number.isSafeInteger(+start)||!Number.isSafeInteger(+now)||+start!==+getSiteMidnight(start,timezone)||start>now)throw new Error('Expected a started local day');
            // A fetch time from the future would lock the day against every later fetch.
            if(!Number.isSafeInteger(+fetchedAt)||fetchedAt>now)throw new Error('Invalid fetch time');
            const end=addDaysInSiteTimezone(start,1,timezone);
            if(samples.length>4096||samples.some(r=>r.site_id!==siteId||!(r.timestamp>=start&&r.timestamp<end)))throw new Error('Samples outside the site day');
            // Status compares sample_count with the day's 5-minute slots, so every sample must own one.
            if(samples.some(r=>(+r.timestamp-+start)%300000))throw new Error('Samples off the 5-minute grid');
            if(!samples.length) {
                // Published samples never disappear, so an empty answer for a day with stored samples is a
                // Tesla failure and changes nothing; for a day with nothing stored it is a durable check:
                // an `empty` record, whose check time (fetched_at) only moves forward.
                const kept=(await client.query<{present:boolean}>(`SELECT EXISTS(SELECT 1 FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2 AND ${HAS_SAMPLES_SQL()}) AS present`,[siteId,start])).rows[0].present;
                if(!kept)await client.query(`INSERT INTO "EnergyDayArchive" (site_id,day_start,day_end,revision,format_version,sample_count,expected_slots,
                        attribution_complete,metadata_version,status,fetched_at)
                    VALUES ($1,$2,$3,$4,2,0,$5,false,3,'empty',$6)
                    ON CONFLICT (site_id,day_start) DO UPDATE SET fetched_at=EXCLUDED.fetched_at
                    WHERE "EnergyDayArchive".status='empty' AND "EnergyDayArchive".fetched_at<EXCLUDED.fetched_at`,
                [siteId,start,end,randomUUID(),Math.ceil((+end-+start)/300000),fetchedAt]);
                await client.query('COMMIT');
                return {status:kept?'empty':'checked-empty'};
            }
            const stored=(await client.query<{revision:string;fetched_at:Date|null;status:DayRecordStatus|null;payload_checksum:string|null;
                archive_bucket:string|null;archive_object:string|null;archive_offset:number|null;archive_length:number|null}>(
                `SELECT revision,fetched_at,status,${checksumHexSql('payload_checksum')} AS payload_checksum,archive_bucket,archive_object,archive_offset,archive_length FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2 FOR UPDATE`,[siteId,start])).rows[0];
            // Samples always replace an empty record: an empty answer after they were published was a Tesla failure.
            if(stored?.fetched_at&&stored.status!=='empty'&&+fetchedAt<=+stored.fetched_at) {await client.query('COMMIT');return {status:'superseded',revision:stored.revision};}
            const sorted=samples.map(toSample).sort((a,b)=>+a.timestamp-+b.timestamp);
            const siteLocalDate = siteLocalDateString(start, timezone);
            const {tariffs}=await new TariffTimelineRepo().resolveTariffForDate(client,siteId,siteLocalDate);
            const prepared=this.prepareSamples(siteId,timezone,start,end,sorted,tariffs,fetchedAt,now,site.auth_restored_at);
            // An archived day whose stored bytes match is only trusted while its object still reads back:
            // a lost or corrupt object makes this refetch the repair, writing the fresh bytes inline.
            const sameArchivedBytes=!!stored?.archive_object&&prepared.payloadChecksum===stored.payload_checksum;
            const pointerReadable=sameArchivedBytes&&await this.archivedPayloadReadable(stored);
            if (stored && (!stored.archive_object || pointerReadable) && await this.updateUnchangedDay(client, siteId, start, prepared)) {
                await client.query('COMMIT');
                return {status:'unchanged',revision:stored.revision,attributionComplete:prepared.attributionComplete,
                    dayStatus:prepared.record.status};
            }
            // Identical bytes (only attribution changed) keep the day in the object store, as in reattributeArchiveChunk.
            const pointer=pointerReadable&&stored?.archive_object
                ?{bucket:stored.archive_bucket as string,object:stored.archive_object,offset:stored.archive_offset as number,length:stored.archive_length as number}
                :undefined;
            const revision=await this.replaceDay(client,siteId,start,end,sorted.length,prepared,pointer);
            await client.query('COMMIT');
            if (siteLocalDate < siteLocalDateString(now, timezone)) {
                invalidateClosedDayDerivedCaches(siteId);
            }
            return {status:'written',revision,attributionComplete:prepared.attributionComplete,dayStatus:prepared.record.status};
        } catch(error) {await client.query('ROLLBACK');throw error;}
        finally {client.release(this.transactionTimeoutMs!==undefined);}
    }

    /** Whether an archived row's object still returns bytes matching its checksum. */
    private async archivedPayloadReadable(row:{payload_checksum:string|null;archive_bucket:string|null;archive_object:string|null;archive_offset:number|null;archive_length:number|null}):Promise<boolean> {
        try {
            await resolveArchivedPayloads([{...row,payload:null}],this.objectStore);
            return true;
        } catch(error) {
            if(error instanceof ArchiveReadError)return false;
            throw error;
        }
    }

    /** Re-attribute changed archive days and commit the fenced re-attribution checkpoint atomically. */
    async reattributeArchiveChunk(params: ReattributeArchiveChunkParams): Promise<ReattributeArchiveChunkResult> {
        const { siteId, timezone, candidates, checkpoint } = params;
        const now = params.now ?? new Date();
        const client = await this.pool.connect();
        let rewrittenDays = 0;
        try {
            await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if (candidates.length > 0) {
                if (!await this.claimMutation(client, siteId)) {
                    await client.query('ROLLBACK');
                    return { status: 'busy', rewrittenDays: 0 };
                }
                const site = (await client.query<{ auth_restored_at: Date | null }>(
                    `SELECT ${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()} WHERE s.id=$1`,
                    [siteId]
                )).rows[0];
                const dayStarts = candidates.map(c => c.dayStart);
                const locked = (await client.query<DetailArchiveRecord & { fetched_at: Date | null; status: DayRecordStatus | null }>(
                    `SELECT ${detailColumns}, fetched_at, status FROM "EnergyDayArchive"
                     WHERE site_id=$1 AND day_start = ANY($2::timestamptz[]) FOR UPDATE`,
                    [siteId, dayStarts]
                )).rows;
                // Archived days are fetched from the object store while the rows stay locked; the lock timeout bounds waiters.
                const rows = [
                    ...await this.withPayloads(locked.filter(r => r.status !== 'empty')),
                    ...locked.filter(r => r.status === 'empty'),
                ];
                const rowByStart = new Map<number, (typeof rows)[number]>(
                    rows.map(r => [new Date(r.day_start).getTime(), r])
                );
                for (const candidate of candidates) {
                    const row = rowByStart.get(candidate.dayStart.getTime());
                    if (!row || row.status === 'empty' || !hasPayload(row)) continue;
                    const samples = decodeSamples(row);
                    const fetchedAt = row.fetched_at ? new Date(row.fetched_at) : now;
                    const prepared = this.prepareSamples(
                        siteId,
                        timezone,
                        candidate.dayStart,
                        candidate.dayEnd,
                        samples,
                        candidate.tariffs,
                        fetchedAt,
                        now,
                        site?.auth_restored_at ?? null
                    );
                    // Identical bytes keep the day in the object store; changed bytes land in Postgres.
                    const pointer = row.archive_object !== null && prepared.payloadChecksum === row.payload_checksum
                        ? { bucket: row.archive_bucket as string, object: row.archive_object, offset: row.archive_offset as number, length: row.archive_length as number }
                        : undefined;
                    await this.replaceDay(client, siteId, candidate.dayStart, candidate.dayEnd, samples.length, prepared, pointer);
                    rewrittenDays++;
                }
            }
            const keep = await checkpoint(client);
            if (!keep) {
                await client.query('ROLLBACK');
                return { status: 'superseded', rewrittenDays: 0 };
            }
            await client.query('COMMIT');
            if (rewrittenDays > 0) {
                invalidateCycleRollupCache(siteId);
            }
            return { status: 'committed', rewrittenDays };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release(this.transactionTimeoutMs !== undefined);
        }
    }

    /** Every non-empty day record starting in `[monthStart, monthEnd)`, payloads resolved; call outside any transaction. */
    async readMonthForArchive(siteId: string, monthStart: Date, monthEnd: Date): Promise<MonthArchiveDay[]> {
        if (!siteId || !Number.isSafeInteger(+monthStart) || !Number.isSafeInteger(+monthEnd) || monthStart >= monthEnd) throw new Error('Invalid archive month');
        const found = (await this.pool.query<PointerColumns & { day_start: Date; revision: string }>(
            `SELECT day_start,revision,payload,${POINTER_COLUMNS_SQL} FROM "EnergyDayArchive"
             WHERE site_id=$1 AND day_start>=$2 AND day_start<$3 AND ${HAS_SAMPLES_SQL()} AND ${checksumHexSql('payload_checksum')} IS NOT NULL
             ORDER BY day_start`, [siteId, monthStart, monthEnd])).rows;
        const rows = await this.withPayloads(found);
        return rows.map(r => ({
            dayStart: new Date(r.day_start),
            revision: r.revision,
            payload: r.payload,
            payloadChecksum: r.payload_checksum as string,
            pointer: r.archive_object === null ? null
                : { bucket: r.archive_bucket as string, object: r.archive_object, offset: Number(r.archive_offset), length: Number(r.archive_length) },
        }));
    }

    /**
     * Points days at their packed object and drops the inline payload and the latest-sample projection
     * (an archived day is settled; the latest readers decode its payload if they ever reach it). A day whose revision changed
     * since it was packed is skipped and keeps its payload. Throws ArchiveBusyError when the site's writer lock is held.
     */
    async attachArchivePointers(siteId: string, entries: Array<{ dayStart: Date; revision: string; pointer: ArchivePointer }>): Promise<{ attached: number; skipped: number }> {
        if (!entries.length) return { attached: 0, skipped: 0 };
        const client = await this.pool.connect();
        try {
            await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
            await this.boundTransaction(client);
            await client.query("SET LOCAL statement_timeout = '15s'");
            await client.query("SET LOCAL lock_timeout = '3s'");
            await this.mutationGuard?.(client);
            if (!await this.claimMutation(client, siteId)) {
                await client.query('ROLLBACK');
                throw new ArchiveBusyError(siteId);
            }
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
            client.release(this.transactionTimeoutMs !== undefined);
        }
    }

    /** Account deletion must see the completed upload in its final prefix scan. */
    async withLiveArchiveSite(siteId: string, days: MonthArchiveDay[], bucket: string, plainKey: string,
        upload: (queued: boolean) => Promise<void>): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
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
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    private async lockArchiveKey(client: PoolClient, bucket: string, key: string) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext('archive-upload'), hashtext($1))", [bucket + '/' + key]);
    }

    async tombstoneObject(bucket: string, objectKey: string, siteId: string): Promise<void> {
        const client = await this.pool.connect();
        try {
            await client.query('BEGIN');
            await this.lockArchiveKey(client, bucket, objectKey);
            await client.query(
                `INSERT INTO "ArchiveObjectTombstone" (bucket,object_key,delete_now)
                 VALUES ($1,$2,NOT EXISTS (SELECT 1 FROM "Site" WHERE id=$3 FOR KEY SHARE))
                 ON CONFLICT (bucket,object_key) DO UPDATE
                    SET delete_now = "ArchiveObjectTombstone".delete_now OR EXCLUDED.delete_now`,
                [bucket, objectKey, siteId]);
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    /** Format 2: verify the lossless round trip, derive segments from the current tariff, then summaries, status and projections. */
    private prepareSamples(siteId:string,timezone:string,start:Date,end:Date,samples:EnergySample[],tariffs:Tariff[],fetchedAt:Date,now:Date,reachableSince:Date|null=null):PreparedDay {
        if(!tariffs.length)throw new Error('No current tariff');
        const archive=encodeDaySamples(samples,start,end,'brotli');
        const recovered=decodeDaySamples(archive,{siteId,start,end});
        deepStrictEqual(recovered,samples);
        const attribution=deriveDayAttribution(new Schedule(tariffs,timezone),Number(tariffs[0].id),start,end);
        const metadata=buildDayMetadataV3(recovered,attribution,start,end);
        const status=dayStatus({end,sampleCount:recovered.length,expectedSlots:archive.expectedSlots,now,reachableSince});
        const payloadChecksum=createHash('sha256').update(archive.data).digest('hex');
        const latest=buildLatestMetadata(recovered,{siteId,start,end,archiveChecksum:archive.sha256});
        return {archive,summaries:metadata.summaries,attributionComplete:metadata.attributionComplete,metadata,payloadChecksum,latest,record:{attribution,status,fetchedAt}};
    }

    /** Preserve the revision only when the persisted data itself verifies against the new content. */
    private async updateUnchangedDay(client: PoolClient, siteId: string, start: Date, day: PreparedDay): Promise<boolean> {
        const { archive, metadata, latest, payloadChecksum, record } = day;
        await client.query('SAVEPOINT compare_day');
        try {
            const result = await client.query(`
                UPDATE "EnergyDayArchive" SET fetched_at=$3,status=$4
                WHERE site_id=$1 AND day_start=$2 AND format_version=2 AND metadata_version=3
                    AND ${checksumHexSql('checksum')}=$5 AND ${checksumHexSql('metadata_checksum')}=$6
                    -- An archived day keeps no latest projection; its payload checksum still pins the samples.
                    AND (${checksumHexSql('latest_checksum')}=$7 OR latest_metadata IS NULL AND ${checksumHexSql('latest_checksum')} IS NULL AND archive_object IS NOT NULL)
                    AND ${checksumHexSql('payload_checksum')}=$8
                    AND (payload IS NULL AND archive_object IS NOT NULL OR encode(sha256(payload),'hex')=$8)
                    AND ${DAY_ATTRIBUTION_SQL()}=$9::jsonb
                    AND public.verify_compact_day_metadata(site_id,day_start,false)
                    AND CASE WHEN latest_metadata IS NULL THEN true ELSE public.verify_compact_latest_metadata(site_id,day_start) END
            `, [siteId,start,record.fetchedAt,record.status,archive.sha256,metadata.checksum,
                latest.checksum,payloadChecksum,JSON.stringify(record.attribution)]);
            return result.rowCount === 1;
        } catch (error) {
            if (!(error instanceof Error) || !/^(Day|Latest) metadata mismatch$/.test(error.message)) throw error;
            // A fresh Tesla snapshot can repair corrupt stored metadata or summary rows.
            await client.query('ROLLBACK TO SAVEPOINT compare_day');
            return false;
        }
    }

    /** Replace the sample payload and summaries with a new format-2 day revision. */
    private async replaceDay(client:PoolClient,siteId:string,start:Date,end:Date,sampleCount:number,day:PreparedDay,pointer?:ArchivePointer):Promise<string> {
        const {archive,summaries,attributionComplete,metadata,payloadChecksum,latest,record}=day;
        const revision = randomUUID();
        await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2',[siteId,start]);
        // The timeline is shared by content (DayAttribution); an archived day keeps no latest projection.
        await client.query(`INSERT INTO "EnergyDayArchive" (site_id,day_start,day_end,revision,format_version,codec,axis,checksum_bin,payload,sample_count,expected_slots,attribution_complete,first_timestamp,last_timestamp,max_interior_gap_ms,metadata_checksum_bin,metadata_version,latest_metadata,latest_checksum_bin,payload_checksum_bin,attribution_id,status,fetched_at,archive_bucket,archive_object,archive_offset,archive_length)
            VALUES ($1,$2,$3,$4,$5,$6,$7,decode($8,'hex'),$9,$10,$11,$12,$13,$14,$15,decode($16,'hex'),$17,$18,decode($19,'hex'),decode($20,'hex'),public.intern_day_attribution($21::jsonb),$22,$23,$24,$25,$26,$27)`,[siteId,start,end,revision,2,archive.codec,archive.axis,archive.sha256,pointer?null:archive.data,sampleCount,archive.expectedSlots,attributionComplete,metadata.first,metadata.last,metadata.maxInteriorGapMs,metadata.checksum,3,pointer?null:JSON.stringify(latest.data),pointer?null:latest.checksum,payloadChecksum,
            JSON.stringify(record.attribution),record.status,record.fetchedAt,
            pointer?.bucket??null,pointer?.object??null,pointer?.offset??null,pointer?.length??null]);
        // One statement for all of the day's summary rows.
        if(summaries.length) await client.query(`INSERT INTO "EnergyDaySummary" (site_id,day_start,revision,tariff_id,tariff_schedule_id,
            load_power,solar_power,grid_power,battery_power,sample_import_wh,sample_export_wh,sample_charge_wh,sample_discharge_wh,sample_count)
            VALUES ${summaries.map((_,i)=>`($1,$2,$3,${Array.from({length:11},(_,j)=>'$'+(4+i*11+j)).join(',')})`).join(',')}`,
            [siteId,start,revision,...summaries.flatMap(s=>[s.tariff_id,s.tariff_schedule_id,
                s.load_power,s.solar_power,s.grid_power,s.battery_power,s.sample_import_wh,s.sample_export_wh,s.sample_charge_wh,s.sample_discharge_wh,s.sample_count])]);
        return revision;
    }
}
