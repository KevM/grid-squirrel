import type { MonthArchiveDay } from './archive-lifecycle';
import type { CycleAggregateRow } from '@/features/billing/domain/usage-types';
import type { Pool, PoolClient } from 'pg';
import type { LatestEnergySnapshot, DailyCoverageStat } from './history-reader';
import type {EnergyDayRecord} from './compact-day-record';
import { decodeDayFlows, decodeDaySolar, type DayArchive, type DayRollup, type EnergySample } from './compact-energy';
import { verifyLatestMetadata, type LatestMetadata, type LatestSample } from './compact-latest-metadata';
import { DAY_GAP_HEAL_DAYS, type DayRecordStatus, type EmptyDayState } from './day-attribution';
import { beginTransaction, tryRollback } from '../pg-transaction';
import { ArchiveReadError, type ArchiveObjectStore } from '../history-archive/object-store';
import { checksumHexSql } from '../history-archive/checksum-columns';
import { POINTER_COLUMNS_SQL, resolveArchivedPayloads, type PointerColumns } from '../history-archive/payload-resolver';
import type { HistoryReadStats } from '../history-read-stats';
import type { ScalarHistoryMode, ScalarHistorySnapshot, AggregateHistorySnapshot, FinalizedHistoryDay, HistorySnapshot, HistorySnapshotStore } from './compact-history-reader';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';
import { DAY_ATTRIBUTION_SQL, HAS_SAMPLES_SQL, MODERN_METADATA_SQL, SETTLED_ARCHIVE_DAY_SQL } from './day-sql';
import {
    type DetailArchiveRecord,
    type WithPayload,
    type ResolvedDetail,
    archiveOf,
    decodeSamples,
    detailColumns,
    hasPayload,
} from './archive-detail';

type ArchiveRecord=EnergyDayRecord;
/**
 * An empty answer is Tesla's final one: requested after the day ended, and older than the gap-heal
 * window counted from the later of the day's end and the owner's last Tesla access restore.
 * Expects `a` (archive), `s` (Site), `u` (User), `$4` = now and `$5` = DAY_GAP_HEAL_DAYS.
 */
const SETTLED_EMPTY_ANSWER_SQL=`(a.fetched_at >= a.day_end AND GREATEST(a.day_end,${siteAuthRestoredSql()}) < $4::timestamptz - make_interval(days => $5))`;

type PointerKeys = keyof PointerColumns;
/** The status is non-null: the read filters `status IS NOT NULL`. */
type SolarArchiveRecord = Omit<Pick<ArchiveRecord, 'site_id'|'day_start'|'day_end'|'status'|'fetched_at'|'codec'|'axis'|'checksum'|'expected_slots'|PointerKeys>,'status'> & { status: DayRecordStatus };
/** A stored day's solar samples; `samples` is empty for an `empty` day. */
export interface SolarHistoryDay { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; samples:{timestamp:Date;solarWh:number}[] }
/** A stored day's energy flow samples; `samples` is empty for an `empty` day. */
export interface EnergyHistorySample { timestamp:Date; solarWh:number; loadWh:number; gridWh:number; batteryWh:number; batterySoc:number|null }
export interface EnergyHistoryDay { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; samples:EnergyHistorySample[] }
/** A stored day's identity without its samples: `revision` and `payloadChecksum` change whenever the samples do. */
export interface DayVersion { dayStart:Date; status:DayRecordStatus; fetchedAt:Date|null; expectedSlots:number; revision:string; payloadChecksum:string|null; settledEmpty:boolean }
type LatestArchiveRecord=Pick<ArchiveRecord,'site_id'|'day_start'|'day_end'|'format_version'|'metadata_version'|'checksum'|'latest_metadata'|'latest_checksum'|'archive_object'>;
const latestColumns=`site_id,day_start,day_end,format_version,metadata_version,${checksumHexSql('checksum')} AS checksum,latest_metadata,${checksumHexSql('latest_checksum')} AS latest_checksum,archive_object`;
/**
 * An archived day keeps no latest-sample projection (dropped when its payload moves to the object
 * store, to save ~330 B a row); its latest sample comes from decoding the payload instead.
 */
const projectionDropped=(a:LatestArchiveRecord):boolean=>a.latest_metadata===null&&a.latest_checksum===null&&a.archive_object!==null;
const projectedEnergy=(s:LatestSample):LatestEnergySnapshot=>({...s,timestamp:new Date(s.timestamp)});
function verifyLatest(a:LatestArchiveRecord):LatestMetadata {
    if((a.format_version!==2||a.metadata_version!==3)||!a.latest_metadata||!a.latest_checksum)throw new Error('Latest metadata mismatch');
    verifyLatestMetadata(a.latest_metadata,a.latest_checksum,{siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),archiveChecksum:a.checksum});
    return a.latest_metadata;
}
interface SummaryRecord extends Omit<DayRollup, 'day'> { day_start: Date; revision: string }
function summary(s: SummaryRecord): DayRollup {
    return { site_id:s.site_id, day:new Date(s.day_start), tariff_id:Number(s.tariff_id),
        tariff_schedule_id:s.tariff_schedule_id===null ? null : Number(s.tariff_schedule_id),
        load_power:Number(s.load_power), solar_power:Number(s.solar_power), grid_power:Number(s.grid_power), battery_power:Number(s.battery_power),
        sample_import_wh:Number(s.sample_import_wh), sample_export_wh:Number(s.sample_export_wh),
        sample_charge_wh:Number(s.sample_charge_wh), sample_discharge_wh:Number(s.sample_discharge_wh), sample_count:Number(s.sample_count) };
}
/** A day's chart payload and summaries for the reader; format 2 carries its segment timeline. */
function detailDay(a:ResolvedDetail,summaries:SummaryRecord[]):FinalizedHistoryDay {
    if((a.format_version!==2||a.metadata_version!==3)||!a.attribution)throw new Error('Unsupported archive version');
    return {siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),attributionComplete:a.attribution_complete,archive:archiveOf(a),
        summaries:summaries.filter(s=>s.revision===a.revision).map(summary),attribution:a.attribution};
}

type DetailRows = { rows: DetailArchiveRecord[]; summaries: SummaryRecord[] };
type Candidate<T> = { projected: T } | { detail: DetailArchiveRecord };

function validateWindow(siteId: string, start: Date, end: Date) {
    if (!siteId || !Number.isSafeInteger(+start) || !Number.isSafeInteger(+end) || +end - +start > 366 * 86400000) {
        throw new Error('History window invalid or exceeds 366 days');
    }
}

export class HistoryReads implements HistorySnapshotStore {
    constructor(protected readonly pool: Pool, protected readonly objectStore: ArchiveObjectStore | null) {}

    // Return rows only. Resolve object-store pointers after releasing the connection.
    private async readTransaction<T>(read: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.pool.connect();
        let discard = false;
        try {
            await beginTransaction(client, 'ISOLATION LEVEL REPEATABLE READ READ ONLY');
            await client.query("SET LOCAL statement_timeout='15s'");
            const result = await read(client);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            discard = !await tryRollback(client);
            throw error;
        } finally {
            client.release(discard);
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

    /** Fetches archived payloads from the object store; call after the read transaction commits. */
    protected async withPayloads<T extends PointerColumns>(rows:T[]):Promise<WithPayload<T>[]> {
        const resolved=await resolveArchivedPayloads(rows,this.objectStore);
        return resolved.map(row=>{
            if(!hasPayload(row))throw new ArchiveReadError('Day record has neither a payload nor an archive pointer');
            return row;
        });
    }

    private async resolveDetail(read: DetailRows): Promise<HistorySnapshot> {
        const rows = await this.withPayloads(read.rows);
        return { days: rows.map(row => detailDay(row, read.summaries)) };
    }

    async readSnapshot(siteId: string, start: Date, end: Date): Promise<HistorySnapshot> {
        validateWindow(siteId, start, end);
        if (start >= end) return { days: [] };
        const read = await this.readTransaction(async client => {
            const archives = await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive"
                WHERE site_id=$1 AND day_start < $3 AND day_end > $2 AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`, [siteId,start,end]);
            const summaries = await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s
                JOIN "EnergyDayArchive" a USING (site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start < $3 AND a.day_end > $2
                ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`, [siteId,start,end]);
            return { rows: archives.rows, summaries: summaries.rows };
        });
        return this.resolveDetail(read);
    }

    // Only inspect the previous day if the newest day has no eligible sample.
    private async latest<T>(
        asOf: Date,
        candidate: (client: PoolClient, index: number) => Promise<Candidate<T> | null>,
        project: (sample: EnergySample) => T,
    ): Promise<T | null> {
        for (let index = 0; index < 2; index++) {
            const result = await this.readTransaction(client => candidate(client, index));
            if (!result) return null;
            if ('projected' in result) return result.projected;
            const [detail] = await this.withPayloads([result.detail]);
            const sample = decodeSamples(detail).findLast(row => row.timestamp <= asOf);
            if (sample) return project(sample);
        }
        return null;
    }

    private async latestDetail(client: PoolClient, siteId: string, day: Date) {
        const result = await client.query<DetailArchiveRecord>(
            `SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2`,
            [siteId, day],
        );
        return { detail: result.rows[0] };
    }

    async getLatestEnergyData(siteId:string,asOf=new Date()):Promise<LatestEnergySnapshot|null> {
        if(!siteId||!Number.isSafeInteger(+asOf))throw new Error('Invalid latest energy window');
        return this.latest<LatestEnergySnapshot>(asOf, async (client, index) => {
            const a=(await client.query<LatestArchiveRecord>(`SELECT ${latestColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<=$2
                AND ${HAS_SAMPLES_SQL()} ORDER BY day_start DESC LIMIT 1 OFFSET $3`,[siteId,asOf,index])).rows[0];
            if (!a) return null;
            const latest = projectionDropped(a) ? null : verifyLatest(a);
            if (latest && latest.sample.timestamp <= +asOf) return { projected: projectedEnergy(latest.sample) };
            return this.latestDetail(client, siteId, a.day_start);
        }, row => ({
            timestamp: row.timestamp, batterySoc: row.battery_soc ?? null, batteryPower: row.battery_power,
            solarPower: row.solar_power, gridPower: row.grid_power, loadPower: row.load_power,
        }));
    }

    /**
     * Scalar freshness, today's open record included. Only a historical cutoff
     * before the latest sample needs the day's payload.
     */
    async getLatestTimestamp(siteId:string,asOf=new Date()):Promise<Date|null> {
        if(!siteId||!Number.isSafeInteger(+asOf)) throw new Error('Invalid site');
        return this.latest<Date>(asOf, async (client, index) => {
            const archive=(await client.query<{day_start:Date;day_end:Date;last_timestamp:Date|null;verified:boolean}>(`SELECT day_start,day_end,last_timestamp,
                CASE WHEN ${MODERN_METADATA_SQL()}
                    THEN public.verify_compact_day_metadata(site_id,day_start,false) ELSE false END AS verified
                FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<=$2 AND ${HAS_SAMPLES_SQL()} ORDER BY day_start DESC LIMIT 1 OFFSET $3`,[siteId,asOf,index])).rows[0];
            if (!archive) return null;
            if (!archive.verified || !archive.last_timestamp) throw new Error('Day metadata mismatch');
            if (archive.last_timestamp <= asOf) return { projected: new Date(archive.last_timestamp) };
            return this.latestDetail(client, siteId, archive.day_start);
        }, row => row.timestamp);
    }

    async hasData(siteId:string):Promise<boolean> {
        const result=await this.pool.query<{present:boolean}>(`SELECT EXISTS (SELECT 1 FROM "EnergyDayArchive" WHERE site_id=$1 AND ${HAS_SAMPLES_SQL()}) AS present`,[siteId]);
        return result.rows[0].present;
    }

    async readAggregateSnapshot(siteId:string,start:Date,end:Date):Promise<AggregateHistorySnapshot> {
        validateWindow(siteId, start, end);
        if (start>=end) return {timezone:null,fullDays:[],detail:{days:[]}};
        const { snapshot, partial } = await this.readTransaction(async client => {
            const site=await client.query<{timezone:string}>('SELECT timezone FROM "Site" WHERE id=$1',[siteId]);
            // Deliberately omit payload: complete modern days require only scalar metadata.
            const full=await client.query<Omit<ArchiveRecord,'payload'>>(`SELECT site_id,day_start,day_end,revision,format_version,codec,axis,${checksumHexSql('checksum')} AS checksum,
                expected_slots,sample_count,attribution_complete,first_timestamp,last_timestamp,max_interior_gap_ms,${checksumHexSql('metadata_checksum')} AS metadata_checksum,metadata_version,${DAY_ATTRIBUTION_SQL()} AS attribution
                FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start >= $2 AND day_end <= $3 AND ${checksumHexSql('metadata_checksum')} IS NOT NULL ORDER BY day_start`,[siteId,start,end]);
            const partial=await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<$3 AND day_end>$2
                AND NOT (day_start >= $2 AND day_end <= $3 AND ${checksumHexSql('metadata_checksum')} IS NOT NULL) AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`,[siteId,start,end]);
            const summaries=(await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s JOIN "EnergyDayArchive" a USING (site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2 ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`,[siteId,start,end])).rows;
            const fullDays=full.rows.map(a=>({siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end),attributionComplete:a.attribution_complete,
                sampleCount:a.sample_count,first:new Date(a.first_timestamp??NaN),last:new Date(a.last_timestamp??NaN),
                maxInteriorGapMs:a.max_interior_gap_ms??NaN,checksum:a.metadata_checksum??'',checksumVersion:a.metadata_version,summaries:summaries.filter(s=>s.revision===a.revision).map(summary),
                attribution:a.attribution!}));
            if (full.rows.some(a=>a.format_version!==2||a.metadata_version!==3)) throw new Error('Unsupported archive version');
            return {snapshot:{timezone:site.rows[0]?.timezone??null,fullDays,detail:{days:[]}},partial:{rows:partial.rows,summaries}};
        });
        return partial ? { ...snapshot, detail: await this.resolveDetail(partial) } : snapshot;
    }

    async readScalarSnapshot(siteId:string,start:Date,end:Date,mode:ScalarHistoryMode):Promise<ScalarHistorySnapshot> {
        validateWindow(siteId, start, end);
        if(start>=end) return {timezone:null,aggregates:[],coverage:[],detail:{days:[]}};
        const { snapshot, partial } = await this.readTransaction(async client => {
            const currentDay = mode.currentDay;
            if (currentDay) {
                // Prove the whole-day projection answers the original sample window.
                // Repeatable read keeps the proof, digest and totals on one revision.
                const guard = await client.query<{ compatible: boolean }>(`SELECT NOT EXISTS (
                    SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id=$1
                        AND a.day_start >= $2 AND a.day_start < $4 AND ${HAS_SAMPLES_SQL('a.')}
                        AND (a.day_start = $2 AND a.day_end = $3 AND ${MODERN_METADATA_SQL('a.')}
                            AND a.axis='grid' AND a.last_timestamp < $4 AND a.attribution_complete
                            AND ${DAY_ATTRIBUTION_SQL('a.')}->'segments' = $5::jsonb) IS NOT TRUE
                ) AS compatible`, [siteId, currentDay.start, end, currentDay.cutoff, JSON.stringify(currentDay.segments)]);
                if (!guard.rows[0]?.compatible) {
                    return { snapshot: { currentDayCompatible: false, timezone: null, aggregates: [], coverage: [], detail: { days: [] } }, partial: null };
                }
            }
            // verify_compact_day_range checks every whole modern day in one query (raising on a
            // mismatch); only billing reads need the attribution lookup.
            const site=await client.query<{timezone:string;has_detail:boolean;verified:boolean;attribution_complete?:boolean}>(`SELECT timezone,
                EXISTS (SELECT 1 FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2
                    AND NOT(a.day_start >= $2 AND a.day_end <= $3 AND ${MODERN_METADATA_SQL('a.')}) AND ${HAS_SAMPLES_SQL('a.')}) AS has_detail,
                public.verify_compact_day_range($1,$2,$3) AS verified${mode.billing?`,
                COALESCE((SELECT bool_and(a.attribution_complete AND NOT EXISTS (
                    SELECT 1 FROM "EnergyDaySummary" s WHERE s.site_id=a.site_id AND s.day_start=a.day_start AND s.revision=a.revision AND s.tariff_schedule_id IS NULL
                )) FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_end <= $3
                    AND ${MODERN_METADATA_SQL('a.')}),true) AS attribution_complete`:''}
                FROM "Site" WHERE id=$1`,[siteId,start,end]);
            if(site.rows[0] && !site.rows[0].verified) throw new Error('Day metadata mismatch');
            const timezone=site.rows[0]?.timezone??null;
            const aggregates:CycleAggregateRow[]=[];const coverage:DailyCoverageStat[]=[];
            const eligible=`SELECT a.site_id,a.day_start,a.revision,a.first_timestamp,a.last_timestamp,a.sample_count,a.max_interior_gap_ms,
                ${SETTLED_ARCHIVE_DAY_SQL} AS settled,(a.metadata_version=3 AND a.status='open') AS is_open,a.fetched_at FROM "EnergyDayArchive" a WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_end <= $3
                AND ${MODERN_METADATA_SQL('a.')}`;
            if(mode.billing) {
                const result=await client.query<CycleAggregateRow>(`WITH eligible AS MATERIALIZED (${eligible})
                    SELECT s.day_start AS day,s.tariff_id,s.tariff_schedule_id,s.load_power,s.solar_power,s.grid_power,s.battery_power
                    FROM "EnergyDaySummary" s JOIN eligible a USING(site_id,day_start,revision) ORDER BY day,tariff_id,tariff_schedule_id`,[siteId,start,end]);
                aggregates.push(...result.rows.map(r=>({...r,day:new Date(r.day),tariff_id:Number(r.tariff_id),tariff_schedule_id:r.tariff_schedule_id===null?null:Number(r.tariff_schedule_id),
                    load_power:Number(r.load_power),solar_power:Number(r.solar_power),grid_power:Number(r.grid_power),battery_power:Number(r.battery_power)})));
            }
            if ((mode.coverage || currentDay) && timezone) {
                const currentDayOnly = currentDay && !mode.coverage;
                const result=await client.query<{key:string;count:number;first:Date;last:Date;gap:number;settled:boolean;is_open:boolean;fetched_at:Date|null}>(`WITH eligible AS MATERIALIZED (${eligible})
                    SELECT to_char(day_start AT TIME ZONE $4::text,'YYYY-MM-DD') AS key,sample_count AS count,
                        first_timestamp AS first,last_timestamp AS last,max_interior_gap_ms AS gap,settled,is_open,fetched_at
                    FROM eligible ${currentDayOnly ? 'WHERE day_start=$5' : ''} ORDER BY day_start`,
                    currentDayOnly ? [siteId,start,end,timezone,currentDay.start] : [siteId,start,end,timezone]);
                coverage.push(...result.rows.map(r=>({localDayKey:r.key,count:r.count,first:new Date(r.first),last:new Date(r.last),maxInteriorGapMs:r.gap,archived:r.settled,
                    ...(r.is_open?{open:true}:{}),...(r.fetched_at?{fetchedAt:new Date(r.fetched_at)}:{})})));
            }
            const partial=site.rows[0]?.has_detail?await client.query<DetailArchiveRecord>(`SELECT ${detailColumns} FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start<$3 AND day_end>$2
                AND NOT (day_start >= $2 AND day_end <= $3 AND ${MODERN_METADATA_SQL()}) AND ${HAS_SAMPLES_SQL()} ORDER BY day_start`,[siteId,start,end]):{rows:[]};
            const summaries=partial.rows.length?(await client.query<SummaryRecord>(`SELECT s.* FROM "EnergyDaySummary" s JOIN "EnergyDayArchive" a USING(site_id,day_start,revision)
                WHERE a.site_id=$1 AND a.day_start<$3 AND a.day_end>$2 AND NOT (a.day_start >= $2 AND a.day_end <= $3 AND ${MODERN_METADATA_SQL('a.')})
                ORDER BY s.day_start,s.tariff_id,s.tariff_schedule_id NULLS FIRST`,[siteId,start,end])).rows:[];
            return {snapshot:{...(currentDay ? {currentDayCompatible: true} : {}),
                ...(mode.billing?{attributionComplete:site.rows[0]?.attribution_complete??true}:{}),timezone,aggregates,coverage,detail:{days:[]}},
                partial:{rows:partial.rows,summaries}};
        });
        return partial ? { ...snapshot, detail: await this.resolveDetail(partial) } : snapshot;
    }

    private async readArchivedDays<T>(
        siteId:string,
        from:Date,
        end:Date,
        changedSince:Date|null,
        limit:number,
        decodeSamples:(archive:DayArchive,identity:{siteId:string;start:Date;end:Date})=>T[],
        stats?:HistoryReadStats,
    ):Promise<{dayStart:Date;status:DayRecordStatus;fetchedAt:Date|null;expectedSlots:number;samples:T[]}[]> {
        if(!siteId||!Number.isSafeInteger(+from)||!Number.isSafeInteger(+end)||!Number.isSafeInteger(limit)||limit<1)throw new Error('Invalid solar history request');
        const params:unknown[]=changedSince?[siteId,from,end,changedSince,limit]:[siteId,from,end,limit];
        const dbStart=performance.now();
        const found=(await this.pool.query<SolarArchiveRecord>(`SELECT site_id,day_start,day_end,status,fetched_at,codec,axis,${checksumHexSql('checksum')} AS checksum,payload,expected_slots,${POINTER_COLUMNS_SQL}
            FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start>=$2 AND day_start<$3 AND status IS NOT NULL${changedSince?' AND fetched_at>$4':''}
            ORDER BY day_start LIMIT $${params.length}`,params)).rows;
        // An empty day has no payload and no pointer, so it passes through; every other day must resolve to one.
        const r2Start=performance.now();
        const rows=await resolveArchivedPayloads(found,this.objectStore,stats);
        const decodeStart=performance.now();
        const days=rows.map(a=>{
            const base={dayStart:new Date(a.day_start),status:a.status,fetchedAt:a.fetched_at,expectedSlots:a.expected_slots};
            if(a.status==='empty')return {...base,samples:[]};
            if(!hasPayload(a))throw new ArchiveReadError('Day record has neither a payload nor an archive pointer');
            return {...base,samples:decodeSamples({codec:a.codec!,axis:a.axis!,sha256:a.checksum!,data:a.payload,expectedSlots:a.expected_slots},
                {siteId:a.site_id,start:new Date(a.day_start),end:new Date(a.day_end)})};
        });
        if(stats){
            stats.dbMs+=r2Start-dbStart;
            stats.r2Ms+=decodeStart-r2Start;
            stats.decodeMs+=performance.now()-decodeStart;
            stats.r2Days+=found.filter(a=>!a.payload&&a.archive_object!==null).length;
        }
        return days;
    }

    /**
     * Solar samples of archived days for the phone's on-device layout detection: one read, decoding only the solar channel.
     * `changedSince` keeps days whose fetch is strictly newer (a sync watermark); days come oldest first, at most `limit`.
     */
    async readSolarDays(siteId:string,from:Date,end:Date,changedSince:Date|null,limit:number,stats?:HistoryReadStats):Promise<SolarHistoryDay[]> {
        return this.readArchivedDays(siteId,from,end,changedSince,limit,decodeDaySolar,stats);
    }

    /**
     * Flow samples (solar, load, grid, battery, battery SoC) of archived days for the phone's on-device history & bill pricing.
     * `changedSince` keeps days whose fetch is strictly newer (a sync watermark); days come oldest first, at most `limit`.
     */
    async readEnergyDays(siteId:string,from:Date,end:Date,changedSince:Date|null,limit:number,stats?:HistoryReadStats):Promise<EnergyHistoryDay[]> {
        return this.readArchivedDays(siteId,from,end,changedSince,limit,decodeDayFlows,stats);
    }

    /** A day record's status (`empty` when Tesla answered with no samples) and fetch time, for deciding whether Tesla's answer for it is final. */
    async getDayRecordState(siteId:string,start:Date):Promise<{status:DayRecordStatus|null;fetchedAt:Date|null}|null> {
        const row=(await this.pool.query<{status:DayRecordStatus|null;fetched_at:Date|null}>('SELECT status,fetched_at FROM "EnergyDayArchive" WHERE site_id=$1 AND day_start=$2',[siteId,start])).rows[0];
        return row?{status:row.status,fetchedAt:row.fetched_at}:null;
    }

    /**
     * Days neither a backfill nor import planning need fetch again: `empty` records
     * whose (latest) empty answer was requested after the day ended, older than the
     * gap-heal window (the age rule that makes a short day `gapped`, restarted when the
     * owner's Tesla access last came back).
     * A day with no record was never answered (or its fetch failed) and is fetched;
     * inside the window an empty day is retried like an `open` one.
     */
    async getSettledEmptyDays(siteId:string,from:Date,before:Date,now:Date):Promise<Date[]> {
        return (await this.getEmptyDays(siteId,from,before,now)).filter(d=>d.settled).map(d=>d.dayStart);
    }

    /**
     * Every empty day record starting in [from, before) with its check time, and whether
     * that answer is final (`getSettledEmptyDays`'s rule), so planning can skip settled
     * days and rotate retries of the rest by when they were last checked.
     */
    async getEmptyDays(siteId:string,from:Date,before:Date,now:Date):Promise<EmptyDayState[]> {
        const rows=(await this.pool.query<{day_start:Date;fetched_at:Date;settled:boolean}>(`SELECT a.day_start,a.fetched_at,
            ${SETTLED_EMPTY_ANSWER_SQL} AS settled
            FROM "EnergyDayArchive" a JOIN "Site" s ON s.id=a.site_id LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()}
            WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_start < $3 AND a.status='empty'
            ORDER BY a.day_start`,[siteId,from,before,now,DAY_GAP_HEAL_DAYS])).rows;
        return rows.map(r=>({dayStart:new Date(r.day_start),fetchedAt:new Date(r.fetched_at),settled:r.settled}));
    }

    /**
     * What each stored day in [from, before) would serve, from row metadata only (no payload column, no
     * object-store read): the same rows `readEnergyDays` returns, oldest first, plus the revision and
     * payload checksum that change whenever the day's samples do, and whether an empty day is settled
     * (`getEmptyDays`' rule). `/days` builds its ETag from these.
     */
    async getDayVersions(siteId:string,from:Date,before:Date,now:Date):Promise<DayVersion[]> {
        const rows=(await this.pool.query<{day_start:Date;status:DayRecordStatus;fetched_at:Date|null;expected_slots:number;
            revision:string;payload_checksum:string|null;settled_empty:boolean}>(`SELECT a.day_start,a.status,a.fetched_at,a.expected_slots,
            a.revision,${checksumHexSql('payload_checksum','a.')} AS payload_checksum,(a.status='empty' AND ${SETTLED_EMPTY_ANSWER_SQL}) AS settled_empty
            FROM "EnergyDayArchive" a JOIN "Site" s ON s.id=a.site_id LEFT JOIN "User" u ON u.id=${siteConnectionUserSql()}
            WHERE a.site_id=$1 AND a.day_start >= $2 AND a.day_start < $3 AND a.status IS NOT NULL
            ORDER BY a.day_start`,[siteId,from,before,now,DAY_GAP_HEAL_DAYS])).rows;
        return rows.map(r=>({dayStart:new Date(r.day_start),status:r.status,fetchedAt:r.fetched_at?new Date(r.fetched_at):null,
            expectedSlots:r.expected_slots,revision:r.revision,payloadChecksum:r.payload_checksum,settledEmpty:r.settled_empty===true}));
    }
}
