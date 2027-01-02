import { usableForPlanning } from '@/features/solar/domain/forecast-freshness';
import type { SiteWithTariffs } from '@/lib/db-types';
import { readCurrentBilling } from '@/features/billing/server/current-billing-service';
import { type CachedHouseholdPattern, toPlanningContextDTO } from '@/features/load-planning/domain/household-pattern';
import { loadHouseholdPatternForSite } from '@/features/load-planning/server/household-pattern-service';
import { SiteRepo } from '@/lib/site-repo';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import { pickSmartShiftJob } from '@/features/smart-shift/domain/job-pick';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import { evaluateSmartShiftWasm } from '@/features/load-planning/server/wasm';
import { plannerTiming } from '@/features/load-planning/domain/planner-timing';
import {
    getSolarForecastForSite,
    OPEN_METEO_ATTRIBUTION,
    type SolarForecastResult,
} from '@/features/solar/server/solar-forecast-service';

import type { SmartShiftViewModel } from '../view-model';

export interface EvaluateSmartShiftOptions {
    now?: Date;
    refreshStale?: boolean;
    scheduleBackground?: (fn: () => Promise<void>) => void;
    /** This browser's remembered job (from its cookie); the shared isSelected column is not consulted. */
    jobPick?: string | null;
    /**
     * A bill read the caller already started (any load-timing horizon of at least the 7-day
     * default). Smart Shift only searches to midnight tomorrow and projects to the cycle end, so a
     * longer horizon does not change its result. `refreshStale` is ignored when this is given.
     */
    billing?: ReturnType<typeof readCurrentBilling>;
    /** Pre-started reads shared with sibling callers (e.g. EV forecast) on the same request. */
    householdPattern?: Promise<CachedHouseholdPattern>;
    solarForecast?: Promise<SolarForecastResult>;
    jobs?: Promise<SiteLoadProfile[]>;
    site?: Pick<SiteWithTariffs, 'id' | 'name' | 'timezone' | 'tariffs'>;
    deps?: {
        siteRepo?: Pick<SiteRepo, 'getSite'>;
        jobsRepo?: Pick<SmartShiftJobsRepo, 'listOrSeed'>;
        readBilling?: typeof readCurrentBilling;
        loadPattern?: typeof loadHouseholdPatternForSite;
        getForecast?: typeof getSolarForecastForSite;
        evaluateWasm?: typeof evaluateSmartShiftWasm;
    };
}

export async function evaluateSmartShiftForSite(
    siteId: string,
    options: EvaluateSmartShiftOptions = {},
): Promise<SmartShiftViewModel | null> {
    const now = options.now ?? new Date();
    const siteRepo = options.deps?.siteRepo ?? new SiteRepo();
    const jobsRepo = options.deps?.jobsRepo ?? new SmartShiftJobsRepo();
    const readBilling = options.deps?.readBilling ?? readCurrentBilling;
    const loadPattern = options.deps?.loadPattern ?? loadHouseholdPatternForSite;
    const getForecast = options.deps?.getForecast ?? getSolarForecastForSite;
    const evaluateWasm = options.deps?.evaluateWasm ?? evaluateSmartShiftWasm;

    const site = options.site ?? (await siteRepo.getSite(siteId));
    if (!site) return null;

    const [billingResult, patternEntry, forecastResult, jobs] = await Promise.all([
        options.billing ?? readBilling(siteId, {
            includeOutlook: false,
            includeLoadTimingTimeline: true,
            refreshStale: options.refreshStale,
        }),
        options.householdPattern ?? loadPattern({ id: site.id, timezone: site.timezone }, now),
        options.solarForecast ?? getForecast(
            { id: site.id, timezone: site.timezone },
            {
                now,
                allowBlockingRefresh: false,
                scheduleBackground: options.scheduleBackground,
            },
        ),
        options.jobs ?? jobsRepo.listOrSeed(siteId),
    ]);

    if (billingResult.status !== 'current') {
        return null;
    }

    const { summary } = billingResult;
    const currencyCode = summary.currentBill.currency || 'USD';
    const rawNowSec = Math.floor(now.getTime() / 1000);
    const billingCycleEndSec = Math.floor(Date.parse(summary.currentBill.cycleEnd) / 1000);
    const balanceSourceTimeSec = summary.sources.energyDataThrough
        ? Math.floor(Date.parse(summary.sources.energyDataThrough) / 1000)
        : null;
    const nowSec =
        balanceSourceTimeSec !== null && Number.isFinite(balanceSourceTimeSec)
            ? Math.max(rawNowSec, balanceSourceTimeSec)
            : rawNowSec;

    const selectedJobId = pickSmartShiftJob(jobs, options.jobPick);

    const common = {
        site: { id: site.id, name: site.name, timezone: site.timezone },
        currencyCode, nowSec, billingCycleEndSec, balanceSourceTimeSec, jobs, selectedJobId,
        forecastFetchedAtSec: forecastResult.status === 'ready' ? forecastResult.fetchedAtSec : null,
        energyDataThrough: summary.sources.energyDataThrough,
        calculatedAt: summary.sources.calculatedAt,
    };

    if (!jobs.length || !summary.loadTiming) {
        const hasTariffs = Array.isArray(site.tariffs) && site.tariffs.length > 0;
        const incomplete = summary.currentBill.status === 'incomplete-attribution' && hasTariffs;
        return {
            ...common,
            state: jobs.length ? 'unavailable' : 'no-jobs',
            unavailableReason: !jobs.length ? null : incomplete ? 'incompleteBalance' : 'missingTariff',
            minorUnit: 0.01,
            timing: null,
            evaluations: [],
            usesSolar: false,
            solarAttribution: null,
            forecastStatus: forecastResult.status === 'ready' ? 'ready' : 'none',
        };
    }

    const timing = plannerTiming(summary.loadTiming);
    const contextDto = toPlanningContextDTO(patternEntry, site.timezone);

    const forecastAvailable = usableForPlanning(forecastResult, now);

    const wasmOutput = await evaluateWasm({
        nowSec,
        timing,
        forecastAvailable,
        intervals: forecastAvailable ? forecastResult.intervals : null,
        context: contextDto,
        balanceSourceTimeSec,
        billingCycleEndSec,
        currencyCode,
        timeZone: site.timezone,
        profiles: jobs.map(job => ({
            id: job.id,
            name: job.name,
            kind: job.kind,
            energyKwh: job.energyKwh,
            durationHours: job.durationHours,
            carSettings: job.carSettings ?? null,
            size: job.size ?? null,
            actionVerb: job.actionVerb ?? null,
            symbol: job.symbol ?? null,
        })),
    });

    const selectedEval =
        wasmOutput.evaluations.find(e => e.profileId === selectedJobId) ?? wasmOutput.evaluations[0] ?? null;
    const usesSolar = selectedEval?.projection === 'forecast';
    const forecastStatus: 'ready' | 'none' | 'unusable' =
        forecastAvailable && usesSolar
            ? 'ready'
            : forecastResult.status === 'ready' || selectedEval?.forecastUnavailableReason
              ? 'unusable'
              : 'none';

    return {
        ...common,
        state: 'ready',
        minorUnit: wasmOutput.minorUnit,
        timing,
        evaluations: wasmOutput.evaluations,
        unavailableReason: null,
        usesSolar,
        solarAttribution: usesSolar ? OPEN_METEO_ATTRIBUTION : null,
        forecastStatus,
    };
}
