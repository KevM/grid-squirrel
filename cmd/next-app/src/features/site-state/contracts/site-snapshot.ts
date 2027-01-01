import type { DayRecordJson } from '@/lib/day-records';
import type { Tariff } from '@/lib/db-types';
import type { MobileBillSummary, MobileLivePowerContract, MobileHistoryRefreshStatus } from '@/lib/mobile-dashboard-contract';
import type { PriorCycleBalances } from '../domain/derive';

export interface SiteStoreSite {
    id: string;
    name: string;
    timezone: string;
    billingStartDay: number;
    sankeyRenderer?: string | null;
}

/** What the server render hands the store. */
export interface SiteStoreInitialData {
    site: SiteStoreSite;
    tariffs: Tariff[];
    priorCycle: PriorCycleBalances | null;
    today: DayRecordJson | null;
    /** Revision of `today` as `POST /days/today/refresh` reports it, when it was read consistently. */
    todayEtag: string | null;
    yesterday: DayRecordJson | null;
    /** The stored live reading when recent; never a fresh Tesla call during the render. */
    power: MobileLivePowerContract | null;
}

export type SitePowerError = 'unauthorized' | 'connection-required' | 'failed';
export type BillSummaryError = 'unauthorized' | 'failed';

export interface SiteStoreState {
    siteId: string;
    hydrated: boolean;
    site: SiteStoreSite | null;
    tariffs: Tariff[];
    priorCycle: PriorCycleBalances | null;
    today: DayRecordJson | null;
    todayEtag: string | null;
    /** The etag of the `today` the latest server render showed: the baseline for "did today move since the page rendered". */
    hydratedTodayEtag: string | null;
    yesterday: DayRecordJson | null;
    historyStatus: MobileHistoryRefreshStatus | null;
    power: MobileLivePowerContract | null;
    powerError: SitePowerError | null;
    /** Tesla needs reconnecting (409 from either endpoint); stored data stays. */
    connectionRequired: boolean;
    /** At least one power request has finished (successfully or not). */
    powerSettled: boolean;
    /** Server-authoritative cycle bill summary and load timing, hydrated on `/live` and revalidated on change. */
    billSummary: MobileBillSummary | null;
    billSummaryError: BillSummaryError | null;
    /** Epoch ms of the last change: the clock projections are derived at. */
    updatedAt: number;
}

/** `200` body of `POST /api/site/[id]/days/today/refresh`. */
export interface TodayRefreshResponse {
    version: number;
    timeZone: string;
    status: MobileHistoryRefreshStatus;
    /** True when `knownEtag` still matched: `day` is null and the caller keeps its copy. */
    unchanged: boolean;
    day: DayRecordJson | null;
    /** Revision of today's stored record; null when it could not be read consistently. */
    etag: string | null;
}
