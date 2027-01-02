import type { CycleAggregateRow } from '@/features/billing/domain/usage-types';
import type { EnergyData } from '../db-types';
import type { TariffSegment } from './day-attribution';

export interface LatestEnergySnapshot {timestamp:Date;batterySoc:number|null;batteryPower:number;solarPower:number;gridPower:number;loadPower:number}

/**
 * Per-site-local-day coverage summary of the 5-minute `EnergyData` rows that
 * already exist in a window. Replaces shipping every raw timestamp to the
 * client: one row per local day carries enough to reconstruct coverage.
 */
export interface DailyCoverageStat {
    localDayKey: string;
    count: number;
    first: Date | null;
    last: Date | null;
    maxInteriorGapMs: number;
    /**
     * Set by compact reads: the day is a settled archive (see
     * `SETTLED_ARCHIVE_DAY_SQL`), so planning treats it as covered even when
     * its samples have gaps Tesla never filled.
     */
    archived?: boolean;
    /** Set by compact reads: a v2 day record still `open` (today, or a recent day short of samples). */
    open?: boolean;
    /** Set by compact reads: when a v2 day record was fetched from Tesla. */
    fetchedAt?: Date;
}

/** Read backend: day records (`CompactHistoryReader`), the only energy store. */
export interface CycleAggregatesAndCoverage { aggregates:CycleAggregateRow[];coverage:DailyCoverageStat[] }
export interface CurrentBillingDay {
    start: Date;
    cutoff: Date;
    segments: TariffSegment[];
}
export interface EnergyHistoryReader {
    getLatestEnergyData(siteId:string,asOf?:Date):Promise<LatestEnergySnapshot|null>;
    getLatestTimestamp(siteId:string):Promise<Date|null>;
    getCycleAggregatesAndCoverage(siteId:string,start:Date,end:Date,timezone:string):Promise<CycleAggregatesAndCoverage>;
    getBillingSnapshot?(siteId: string, start: Date, dayEnd: Date, currentDay: CurrentBillingDay,
        includeHistoricalCoverage: boolean): Promise<CycleAggregatesAndCoverage | null>;
    getDailyCoverage(siteId: string, start: Date, end: Date, timezone: string): Promise<DailyCoverageStat[]>;
    hasData(siteId: string): Promise<boolean>;
    getRawEnergyData(siteId: string, start: Date, end: Date): Promise<EnergyData[]>;
    getCycleAggregates(siteId: string, start: Date, end: Date, timezone?: string): Promise<CycleAggregateRow[]>;
}
