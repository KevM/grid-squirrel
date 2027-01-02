import { analysisHistoryCoverage, type AnalysisInputs } from './analysis-inputs';
import { readSolarHealthCache, readSolarAnalysisSavingsCycles } from './solar-analysis-repo';
import { evaluateSavingsIncremental } from './solar-analysis-savings';
import { RefreshBudget } from './analysis-budget';
import { completedMonths, evaluateSolarHealthIncremental } from './solar-analysis-health';
import { pool } from '@/lib/db';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { objectStoreFromEnv } from '@/lib/history-archive/config';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';
import { AnalysisYearLoader, readMonthDigests, yearLoadStatsFields } from './solar-analysis-history';
import { refreshSolarAnalysisWeather, weatherLocation } from './solar-analysis-weather';

function planHealth({ history, layout, timeline }: AnalysisInputs) {
    if (!history.first || !history.last) return { unavailable: 'no_history' } as const;
    if (layout?.latitude == null || layout.longitude == null) return { unavailable: 'no_location' } as const;
    if (!layout.manualLayout && !layout.result?.planes.length) return { unavailable: 'no_layout' } as const;
    return {
        layout, first: history.first, location: weatherLocation(layout.latitude, layout.longitude, timeline.timezone),
    };
}

function planSavings({ history, timeline }: AnalysisInputs) {
    if (!history.first) return { unavailable: 'no_history' } as const;
    if (timeline.reattribution && timeline.reattribution.status !== 'idle') return { unavailable: 'repricing' } as const;
    if (!timeline.periods.length) return { unavailable: 'no_rate_plan' } as const;
    if (!timeline.referencePeriods.length) return { unavailable: 'no_fixed_comparison_plan' } as const;
    return { first: history.first, billingDay: history.billing_start_day || 1 };
}

interface PhaseContext {
    siteId: string;
    now: Date;
    timeZone: string;
    loader: AnalysisYearLoader;
    digests: Map<string, string>;
    budget: RefreshBudget;
}

async function runHealth(plan: ReturnType<typeof planHealth>, context: PhaseContext) {
    if (plan.unavailable) return null;
    const { first, location, layout } = plan;
    const { siteId, now, timeZone, loader, digests, budget } = context;
    const cache = await readSolarHealthCache(siteId);
    const weatherStart = performance.now();
    const through = formatSiteDate(addDaysInSiteTimezone(now, -7, timeZone), timeZone);
    const archive = await refreshSolarAnalysisWeather(location, formatSiteDate(first, timeZone), through, cache.weather);
    const weatherMs = performance.now() - weatherStart;
    const { weather } = archive;
    const healthStart = performance.now();
    const monthStart = parseSiteLocalDateToMidnight(`${formatSiteDate(now, timeZone).slice(0, 7)}-01`, timeZone);
    const health = await evaluateSolarHealthIncremental({
        digests: completedMonths(digests, monthStart, timeZone), loader, layout, timeZone, now: monthStart, weather,
        existingCache: cache.health_years, budget: budget.phase(),
    });
    return { archive, health, weatherMs, healthMs: performance.now() - healthStart };
}

async function runSavings(
    plan: ReturnType<typeof planSavings>, context: PhaseContext,
    timeline: AnalysisInputs['timeline'], solarHealth: SolarAnalysisSnapshot['solarHealth'],
) {
    if (plan.unavailable) return null;
    const { first, billingDay } = plan;
    const { siteId, now, loader, digests, budget } = context;
    const savingsStart = performance.now();
    const trend = solarHealth?.trend;
    const savings = await evaluateSavingsIncremental({
        timeline, billingDay, now, first, digests,
        loadDays: (from, to) => loader.days(from, to),
        cache: await readSolarAnalysisSavingsCycles(siteId), budget: budget.phase(),
        measuredAgingPercentPerYear: trend?.agingConfidence ? trend.agingPercentPerYear : undefined,
    });
    return { savings, savingsMs: performance.now() - savingsStart };
}

export async function evaluateAnalysis(siteId: string, inputs: AnalysisInputs, now: Date, budget: RefreshBudget) {
    const { history, timeline } = inputs;
    const healthPlan = planHealth(inputs);
    const savingsPlan = planSavings(inputs);
    const needsHistory = !healthPlan.unavailable || !savingsPlan.unavailable;
    const timeZone = timeline.timezone;
    const end = addDaysInSiteTimezone(getSiteMidnight(now, timeZone), 1, timeZone);
    // Keys come from row metadata read before any day, so a day changing mid-run can only make a key
    // stale (priced again later), never attach older numbers to a newer key.
    const digestStart = performance.now();
    const digests = needsHistory && history.first ? await readMonthDigests(pool, siteId, timeZone, history.first, end) : new Map<string, string>();
    const digestMs = performance.now() - digestStart;
    const loader = new AnalysisYearLoader({
        pool, siteId, timeZone, from: history.first ?? end, end, now, objects: needsHistory && history.first ? objectStoreFromEnv() : null,
    });
    const first = history.first;
    const last = history.last;
    const context = { siteId, now, timeZone, loader, digests, budget };
    const panels = await runHealth(healthPlan, context);
    const health = panels?.health;
    const archive = panels?.archive;
    const solarHealth = health?.complete ? health.solarHealth : null;
    // Savings uses measured aging. Never price it against a partial health run.
    const priced = health?.complete === false ? null : await runSavings(savingsPlan, context, timeline, solarHealth);
    const savings = priced?.savings;
    const caches = { weather: archive?.weather, healthYears: health?.healthYears, savingsCycles: savings?.cache };
    const stats = {
        digestMs, ...yearLoadStatsFields(loader.stats), archiveDays: history.days,
        weatherMs: panels?.weatherMs ?? 0, weatherRequests: archive?.requests ?? 0,
        healthMs: panels?.healthMs ?? 0, healthFinishMs: health?.complete ? health.finishMs ?? 0 : 0,
        computedYears: health?.computedYears ?? 0, cachedYears: health?.cachedYears ?? 0, totalYears: health?.totalYears ?? 0,
        savingsMs: priced?.savingsMs ?? 0, savingsFinishMs: savings?.complete ? savings.finishMs : 0,
        savingsCyclesComputed: savings?.computed ?? 0, savingsCyclesCached: savings?.cached ?? 0, savingsCyclesTotal: savings?.total ?? 0,
    };
    if (health?.complete === false || savings?.complete === false) return { caches, stats, result: null };
    const result: SolarAnalysisSnapshot = {
        computedAt: now.toISOString(),
        historyFrom: first ? formatSiteDate(first, timeZone) : null,
        historyThrough: last ? formatSiteDate(last, timeZone) : null,
        historyCoverage: analysisHistoryCoverage(history.backfill_outcome),
        weatherFrom: archive?.weather?.from ?? null, weatherThrough: archive?.weather?.through ?? null,
        weatherComplete: archive?.complete ?? null, currency: timeline.currency,
        solarHealth, solarHealthUnavailable: healthPlan.unavailable ?? health?.unavailable ?? null,
        savings: savings?.savings ?? null, savingsUnavailable: savingsPlan.unavailable ?? null,
    };
    return { caches, stats, result };
}
