import { cyclePeriods } from './cycle-periods';
import type { Schedule } from '@/lib/schedule';
import type { UsageData } from '@/lib/energy-repo';
import { computeMarginalCost, type MarginalCostBasis } from '@/lib/marginal-cost';
import {
    buildMarginalByKey,
    upcomingPeriods,
    formatRelativeStart,
    periodKey
} from './next-cheaper-period';

export interface LoadTimingActivePeriod {
    name: string;
    buyRate: number;
    sellRate: number;
}

export interface LoadTimingPeriod {
    name: string;
    marginalCost: number | null;
    basis: MarginalCostBasis;
    cycleNetExportKwh: number;
    isActive: boolean;
    nextStartPhrase: string | null;
    buyRate: number;
    sellRate: number;
}

export interface LoadTimingView {
    hasTariff: boolean;
    hasCycleData: boolean;
    activeIsCheapest: boolean;
    periods: LoadTimingPeriod[];
    /**
     * Every TOU period of the current season, including ones this cycle has
     * not reached yet (zero banked surplus, configured rates). `periods` stays
     * limited to what the cycle actually recorded, so the cards and the TRMNL
     * screen are unaffected; only the "can I run this now?" comparison needs
     * the full set.
     */
    pricingPeriods: LoadTimingPeriod[];
    nextCheaper: { name: string; marginalCost: number; phrase: string } | null;
    nextCheaperPhrase: string | null;
    nextStartPhraseByKey: Record<string, string>;
}

/**
 * Single source of truth for the "Load timing this cycle" computation.
 * Consumed by the live page and the TRMNL markup route so web and e-ink
 * never disagree. Pure: no IO, deterministic given its inputs.
 */
export function computeLoadTiming(
    schedule: Schedule,
    cycle: UsageData[],
    now: Date,
    timezone: string,
    activePeriod: LoadTimingActivePeriod | null
): LoadTimingView {
    const active = schedule.getTariffPeriod(now);
    const hasTariff = active !== null || cycle.length > 0;
    const hasCycleData = cycle.length > 0;

    const { groupedCycle, pricingCycle } = cyclePeriods(cycle, active, now);

    const observed = buildMarginalByKey(groupedCycle);
    let nextCheaper: LoadTimingView['nextCheaper'] = null;
    let nextCheaperPhrase: string | null = null;
    let nextStartPhraseByKey: Record<string, string> = {};
    let activeIsCheapest = false;

    if (activePeriod && hasCycleData) {
        const { cheaper, starts } = upcomingPeriods(schedule, now, timezone, active, observed, pricingCycle);
        if (cheaper) {
            const phrase = formatRelativeStart(cheaper.startsAt, now, timezone);
            nextCheaper = { name: cheaper.name, marginalCost: cheaper.marginalCost, phrase };
            nextCheaperPhrase = phrase;
        }

        nextStartPhraseByKey = Object.fromEntries(
            Array.from(starts.entries()).map(([key, start]) => [
                key,
                formatRelativeStart(start, now, timezone)
            ])
        );

        const activeCost = observed.get(periodKey(activePeriod.name))?.marginalCost;
        activeIsCheapest = activeCost != null && [...observed.values()].every(
            ({ marginalCost }) => marginalCost === null || marginalCost >= activeCost
        );
    }

    const toPeriod = (u: UsageData): LoadTimingPeriod => {
        const name = u.touName ?? 'Unknown';
        const { cycleNetExportKwh, marginalCost, basis } = observed.get(periodKey(name)) ?? computeMarginalCost(u);
        const isActive = activePeriod !== null
            && name === activePeriod.name;
        const key = periodKey(name);
        const nextStartPhrase = isActive ? null : (nextStartPhraseByKey[key] ?? null);
        return {
            name, marginalCost, basis, cycleNetExportKwh, isActive, nextStartPhrase,
            buyRate: u.buyRate ?? 0,
            sellRate: u.sellRate ?? 0
        };
    };

    const periods: LoadTimingPeriod[] = groupedCycle.map(toPeriod);
    const pricingPeriods: LoadTimingPeriod[] = pricingCycle.map(toPeriod);

    return {
        hasTariff,
        hasCycleData,
        activeIsCheapest,
        periods,
        pricingPeriods,
        nextCheaper,
        nextCheaperPhrase,
        nextStartPhraseByKey
    };
}
