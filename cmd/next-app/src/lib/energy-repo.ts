import type { Pool } from 'pg';
import type { CycleAggregateRow } from '@/features/billing/domain/usage-types';
import { UsageHistory } from '@/features/billing/server/usage-history';
import { pool, type EnergyData } from './db';
import { sumTodayRows, type TodayTotals } from './today-totals';
import { getSiteMidnight } from './date-utils';
import { SETTLED_ARCHIVE_DAY_SQL } from './energy-history/day-sql';
import type { EnergyHistoryReader, CycleAggregatesAndCoverage, DailyCoverageStat, LatestEnergySnapshot } from './energy-history/history-reader';

export type { EnergyHistoryReader, CurrentBillingDay, CycleAggregatesAndCoverage, DailyCoverageStat, LatestEnergySnapshot } from './energy-history/history-reader';
export type { CycleAggregateRow, UsageData } from '@/features/billing/domain/usage-types';
export { sumTodayRows, type TodayTotals };

export class EnergyRepo {
    constructor(private readonly historyReader: EnergyHistoryReader) {}

    /**
     * Helper to get site-timezone midnight as a global Date object (UTC timestamp)
     */
    static getSiteMidnight(d: Date, tz: string): Date {
        return getSiteMidnight(d, tz);
    }

// === Queries ===
    async getCycleAggregatesAndCoverage(siteId:string,start:Date,end:Date,timezone:string):Promise<CycleAggregatesAndCoverage> {
        return this.historyReader.getCycleAggregatesAndCoverage(siteId,start,end,timezone);
    }

    async getLatestTimestamp(siteId: string): Promise<Date | null> {
        return this.historyReader.getLatestTimestamp(siteId);
    }

    /** One row per site-local day in [start, end) describing the stored samples (see `DailyCoverageStat`). */
    async getDailyCoverage(siteId: string, start: Date, end: Date, timezone: string): Promise<DailyCoverageStat[]> {
        return this.historyReader.getDailyCoverage(siteId,start,end,timezone);
    }

    /**
     * Stored samples on a 5-minute mark within each site's [start, end), for all
     * sites in one query. A count equal to the number of 5-minute slots means the
     * window has no gaps. A settled day record (`SETTLED_ARCHIVE_DAY_SQL`) counts
     * as all of its slots, since planning treats it as covered. Any other record
     * counts its `sample_count` when every sample is on the 5-minute grid
     * (`axis = 'grid'`); an off-grid day counts nothing, so the coverage audit
     * decides. Windows are site-local midnights, so records lie wholly inside them.
     */
    static async countAlignedSamples(
        windows: Array<{ siteId: string; start: Date; end: Date }>,
        database: Pick<Pool, 'query'> = pool
    ): Promise<Map<string, number>> {
        if (windows.length === 0) return new Map();
        const res = await database.query(
            `WITH w AS (
    SELECT * FROM unnest($1::text[], $2::timestamptz[], $3::timestamptz[]) AS w(site_id, start_ts, end_ts)
)
SELECT w.site_id, (
    SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (a.day_end - a.day_start))::int / 300), 0)::int
    FROM "EnergyDayArchive" a
    WHERE a.site_id = w.site_id
      AND a.day_start >= w.start_ts
      AND a.day_end <= w.end_ts
      AND ${SETTLED_ARCHIVE_DAY_SQL}
) + (
    SELECT COALESCE(SUM(a.sample_count), 0)::int
    FROM "EnergyDayArchive" a
    WHERE a.site_id = w.site_id
      AND a.day_start >= w.start_ts
      AND a.day_end <= w.end_ts
      AND a.axis = 'grid'
      AND NOT ${SETTLED_ARCHIVE_DAY_SQL}
) AS n
FROM w`,
            [windows.map(w => w.siteId), windows.map(w => w.start.toISOString()), windows.map(w => w.end.toISOString())]
        );
        return new Map(res.rows.map((r: { site_id: string; n: string | number }) => [r.site_id, Number(r.n)]));
    }

    private get billing() {
        return new UsageHistory(this, this.historyReader);
    }

    getUsageByTOU(siteId: string, start: Date, end: Date, todayRows?: EnergyData[]) {
        return this.billing.getUsageByTOU(siteId, start, end, todayRows);
    }

    getBillOutlook(siteId: string, start: Date, end: Date) {
        return this.billing.getBillOutlook(siteId, start, end);
    }

    getCycleAndTodayTotals(
        siteId: string, cycleStart: Date, todayStart: Date, end: Date,
        todayRows?: { start: Date; rows: EnergyData[] },
    ) {
        return this.billing.getCycleAndTodayTotals(siteId, cycleStart, todayStart, end, todayRows);
    }

    /**
     * Canonical "today so far" totals. Fetches the raw 5-minute rows once and
     * runs them through `sumTodayRows`. Both the live page and the Trmnl
     * markup route call this (or `sumTodayRows` directly on rows they already
     * have) — there should not be a third place that re-derives these.
     */
    async getTodayTotals(siteId: string, todayStart: Date, end: Date): Promise<TodayTotals> {
        const rows = await this.getRawEnergyData(siteId, todayStart, end);
        return sumTodayRows(rows);
    }

    async hasData(siteId: string): Promise<boolean> {
        return this.historyReader.hasData(siteId);
    }

    async getLatestEnergyData(siteId:string,asOf?:Date):Promise<LatestEnergySnapshot|null> {
        return this.historyReader.getLatestEnergyData(siteId,asOf);
    }

    async getCycleAggregates(siteId: string, start: Date, end: Date, timezone?: string): Promise<CycleAggregateRow[]> {
        return this.historyReader.getCycleAggregates(siteId, start, end, timezone);
    }

    async getRawEnergyData(siteId: string, start: Date, end: Date): Promise<EnergyData[]> {
        return this.historyReader.getRawEnergyData(siteId, start, end);
    }
}
