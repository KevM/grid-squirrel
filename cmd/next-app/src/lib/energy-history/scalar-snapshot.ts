import type { PoolClient } from 'pg';
import type { CycleAggregateRow } from '@/features/billing/domain/usage-types';
import type { DailyCoverageStat } from './history-reader';
import type { ScalarHistoryMode } from './compact-history-reader';
import { DAY_ATTRIBUTION_SQL, HAS_SAMPLES_SQL, MODERN_METADATA_SQL, SETTLED_ARCHIVE_DAY_SQL } from './day-sql';
import { detailColumns, type DetailArchiveRecord } from './archive-detail';
import { summariesByRevision, type SummaryRecord } from './day-summaries';

/** Read the proof, scalar totals and partial-day pointers in one repeatable-read snapshot. */
export async function readScalarRows(
    client: PoolClient, siteId: string, start: Date, end: Date, mode: ScalarHistoryMode,
) {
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
        partial:{rows:partial.rows,summaries:summariesByRevision(summaries)}};
}
