import { siteLocalDateString } from '@/lib/calendar-day';
import type { Tariff } from '@/lib/db-types';
import { activePeriodKey } from './derive';

export const POWER_POLL_INTERVAL_MS = 60 * 1000;
export const TODAY_REFRESH_INTERVAL_MS = 5 * 60 * 1000;

// A visible ticker can fire slightly before the previous request's anniversary.
export function intervalDue(now: number, lastAttempt: number | null, interval: number): boolean {
    return lastAttempt === null || now - lastAttempt >= interval - 1000;
}

interface BillInputs {
    todayEtag: string | null;
    site: { timezone: string } | null;
    tariffs: readonly Tariff[];
}

export interface BillBaseline {
    todayEtag: string | null;
    siteDay: string | null;
    periodKey: string | null;
}

export function captureBillBaseline(state: BillInputs, nowMs: number): BillBaseline {
    const now = new Date(nowMs);
    const zone = state.site?.timezone;
    return {
        todayEtag: state.todayEtag,
        siteDay: zone ? siteLocalDateString(now, zone) : null,
        periodKey: activePeriodKey(state.tariffs, zone, now),
    };
}

// The caller owns subscriptions and in-flight requests. Only evaluate an active bill.
export function shouldRefreshBill(
    state: BillInputs & {
        hydrated: boolean;
        billSummaryError: string | null;
        billSummary: { currentBill: { cycleEnd: string } } | null;
    },
    baseline: BillBaseline | null,
    { nowMs, visibilityRegained, attemptedAt, hydrationWaitOver }: {
        nowMs: number;
        visibilityRegained: boolean;
        attemptedAt: number | null;
        hydrationWaitOver: boolean;
    },
): boolean {
    if (state.billSummaryError === 'unauthorized') return false;
    if (!baseline && !state.billSummary) {
        if (!state.hydrated && !hydrationWaitOver) return false;
        return visibilityRegained || intervalDue(nowMs, attemptedAt, POWER_POLL_INTERVAL_MS);
    }
    if (visibilityRegained) return true;
    if (state.todayEtag !== null && state.todayEtag !== baseline?.todayEtag) return true;
    if (baseline && state.site?.timezone) {
        const current = captureBillBaseline(state, nowMs);
        if (baseline.siteDay !== null && current.siteDay !== baseline.siteDay) return true;
        if (baseline.periodKey !== null && current.periodKey !== baseline.periodKey) return true;
    }
    const end = state.billSummary?.currentBill.cycleEnd;
    return Boolean(end && nowMs >= Date.parse(end));
}
