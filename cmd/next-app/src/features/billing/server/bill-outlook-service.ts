import type { BillOutlookViewModel, SolarForecastAttribution } from '../contracts';
import { canProjectBill } from '../domain/can-project-bill';
import { evaluateBillOutlookWasm } from './bill-outlook-wasm';
import type { CachedHouseholdPattern } from '@/lib/household-pattern-cache';
import { loadHouseholdPatternForSite, toPlanningContextDTO } from '@/lib/household-pattern-service';
import type { MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import type { SolarForecastIntervalDTO } from '@/features/solar/contracts/forecast';

export interface BillOutlookSolarForecastInput {
    intervals: SolarForecastIntervalDTO[];
    attribution?: SolarForecastAttribution;
}

export interface LoadBillOutlookInput {
    site: { id: string; name: string; timezone: string };
    summary: MobileBillSummary;
    solarForecast?: BillOutlookSolarForecastInput | null;
    /** A household-pattern read the caller already started; skips loading it again. */
    householdPattern?: Promise<CachedHouseholdPattern>;
    now?: Date;
}

/**
 * Orchestrate current-cycle Bill Outlook for SSR:
 * loads `HouseholdPattern`, checks pre-guards, invokes `evaluateBillOutlookWasm`,
 * and returns a JSON-serializable `BillOutlookViewModel`.
 */
export async function loadBillOutlookViewModel({
    site,
    summary,
    solarForecast = null,
    householdPattern,
    now = new Date(),
}: LoadBillOutlookInput): Promise<BillOutlookViewModel> {
    const { currentBill, outlook } = summary;
    const isIncompleteAttribution = currentBill.status === 'incomplete-attribution';
    const recordedPoints = outlook ? outlook.points.filter((point) => point.complete) : [];
    const isCompleteHistory = Boolean(outlook && outlook.complete);

    const baseModel: BillOutlookViewModel = {
        siteId: site.id,
        siteName: site.name,
        timeZone: site.timezone,
        currency: currentBill.currency,
        cycleStart: currentBill.cycleStart,
        cycleEnd: currentBill.cycleEnd,
        now: now.toISOString(),
        observedThrough: outlook?.observedThrough ?? null,
        estimatedCostSoFar: currentBill.estimatedCost,
        periodsSoFar: currentBill.periods,
        recordedPoints,
        projectedPoints: [],
        usesSolar: false,
        usesHistory: false,
        bestShift: null,
        isCompleteHistory,
        isIncompleteAttribution,
        solarAttribution: null,
    };

    if (!outlook || !canProjectBill(currentBill.status, outlook)) {
        return baseModel;
    }

    const { pattern, computedAt } = await (householdPattern ?? loadHouseholdPatternForSite(site, now));
    const computedAtMs = Date.parse(computedAt);
    const computedAtSec = Number.isFinite(computedAtMs)
        ? Math.floor(computedAtMs / 1000)
        : Math.floor(now.getTime() / 1000);
    const planningContext = toPlanningContextDTO(pattern, site.timezone, computedAtSec);

    if (!planningContext) {
        return baseModel;
    }

    const cycleEndMs = Date.parse(currentBill.cycleEnd);
    const nowSec = Math.floor(now.getTime() / 1000);
    const cycleEndSec = Number.isFinite(cycleEndMs) ? Math.floor(cycleEndMs / 1000) : nowSec;

    try {
        const evaluated = await evaluateBillOutlookWasm({
            history: outlook,
            context: planningContext,
            forecast: solarForecast?.intervals ?? [],
            nowSec,
            cycleEndSec,
        });

        return {
            ...baseModel,
            projectedPoints: evaluated.points,
            usesSolar: evaluated.usesSolar,
            usesHistory: evaluated.usesHistory,
            bestShift: evaluated.bestShift,
            solarAttribution: evaluated.usesSolar ? (solarForecast?.attribution ?? null) : null,
        };
    } catch (error) {
        console.warn('[bill-outlook-service] evaluateBillOutlookWasm failed:', error);
        return baseModel;
    }
}
