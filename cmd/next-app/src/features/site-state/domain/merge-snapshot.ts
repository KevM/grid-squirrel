import type { DayRecordJson } from '@/lib/day-records';
import type { MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import type { SiteStoreInitialData, SiteStoreState, TodayRefreshResponse } from '../contracts/site-snapshot';

export function emptyState(siteId: string, now: number): SiteStoreState {
    return {
        siteId,
        hydrated: false,
        site: null,
        tariffs: [],
        priorCycle: null,
        today: null,
        todayEtag: null,
        hydratedTodayEtag: null,
        yesterday: null,
        historyStatus: null,
        power: null,
        powerError: null,
        connectionRequired: false,
        powerSettled: false,
        billSummary: null,
        billSummaryError: null,
        updatedAt: now,
    };
}

function timeOf(iso: string | null | undefined): number {
    const ms = iso ? Date.parse(iso) : NaN;
    return Number.isFinite(ms) ? ms : -Infinity;
}

/** Whether `next` is at least as fresh as `current` (later day, or same day fetched no earlier). */
function dayIsNewerOrSame(next: DayRecordJson, current: DayRecordJson | null): boolean {
    if (!current) return true;
    if (next.day !== current.day) return next.day > current.day;
    return timeOf(next.fetchedAt) >= timeOf(current.fetchedAt);
}

export function acceptsBill(current: MobileBillSummary | null, next: MobileBillSummary) {
    return !current || timeOf(next.sources.calculatedAt) >= timeOf(current.sources.calculatedAt);
}

// A streamed render can omit a revision for the same record. An explicit refresh
// owns its revision, including a null value when the read was inconsistent.
function mergeToday(
    state: SiteStoreState, next: DayRecordJson | null, etag: string | null, source: 'render' | 'refresh',
): Partial<SiteStoreState> {
    if (!next || !dayIsNewerOrSame(next, state.today)) return {};
    const current = state.today;
    const same = current?.day === next.day && current.fetchedAt === next.fetchedAt;
    return {
        today: next,
        todayEtag: source === 'render' && same ? etag ?? state.todayEtag : etag,
        ...(current && current.day < next.day ? { yesterday: current } : {}),
    };
}

export function mergeRender(state: SiteStoreState, initial: SiteStoreInitialData): Partial<SiteStoreState> {
    const patch: Partial<SiteStoreState> = {
        hydrated: true,
        site: initial.site,
        tariffs: initial.tariffs,
        priorCycle: initial.priorCycle,
        hydratedTodayEtag: initial.todayEtag,
        ...mergeToday(state, initial.today, initial.todayEtag, 'render'),
    };
    if (initial.yesterday && dayIsNewerOrSame(initial.yesterday, patch.yesterday ?? state.yesterday)) {
        patch.yesterday = initial.yesterday;
    }
    if (initial.power && timeOf(initial.power.sources.liveStatusAt) > timeOf(state.power?.sources.liveStatusAt)) {
        patch.power = initial.power;
    }
    return patch;
}

export function mergeRefresh(
    state: SiteStoreState, response: TodayRefreshResponse, knownEtag: string | null,
): Partial<SiteStoreState> {
    const historyStatus = response.status;
    if (!response.unchanged) {
        return { historyStatus, ...mergeToday(state, response.day, response.etag, 'refresh') };
    }
    // A confirmation belongs only to the revision sent with this request.
    if (state.todayEtag !== knownEtag) return { historyStatus };
    return { historyStatus, todayEtag: response.etag ?? state.todayEtag };
}
