import { formatSiteDate } from '@/lib/date-utils';
import { checkIoDeadline } from '@/lib/io-deadline';
import type { WorkBudget } from './analysis-budget';
import { hashValue } from './analysis-cache-key';
import type { AnalysisYearLoader } from './solar-analysis-history';
import { PWUsageCoreWasmError } from '@/lib/pwusage-core-wasm';
import {
    finishSolarHealthWasm,
    evaluateSolarHealthYearWasm,
    makeSolarHealthFinishWasmInput,
    makeSolarHealthYearWasmInputFromFlows,
    type SolarHealthYearCache,
    type SolarHealthYearCacheEntry,
    type SolarHealthYearOutput,
} from './solar-health-wasm';
import type { SolarHealthWeather } from '../contracts/solar-analysis-contract';
import type { SiteSolarLayoutRow } from '../contracts/layout';

/** 2: keyed by the year's month digests instead of the read days. */
const HEALTH_YEAR_CACHE_VERSION = 2;
/** Estimate for a Solar Health year never computed before (Vercel: about 20 s for a full year). */
const DEFAULT_HEALTH_YEAR_MS = 15_000;

function yieldToEventLoop(): Promise<void> {
    return new Promise(resolve => setImmediate(resolve));
}

function computeYearCacheKey(
    year: number,
    digests: Map<string, string>,
    layout: SiteSolarLayoutRow,
    timeZone: string,
    weather: SolarHealthWeather | null,
): string {
    const prefix = `${year}-`;
    const snowDays = weather?.snowDays.filter(day => day.startsWith(prefix)).sort() ?? [];
    const monthDigests = [...digests.entries()].filter(([month]) => month.startsWith(prefix)).sort();
    return hashValue([
        HEALTH_YEAR_CACHE_VERSION,
        year,
        timeZone,
        layout.latitude,
        layout.longitude,
        layout.result,
        layout.manualLayout,
        snowDays,
        monthDigests,
    ]);
}

/**
 * Solar Health changes slowly and is watched over months, so it covers completed site-local months
 * only. The current month's digest changes with every new reading; leaving it out keeps each year's
 * cache key, and so its Solar Health result, unchanged until the month ends. Without this the
 * current year was recomputed (about 22 s) on every hourly refresh.
 */
export function completedMonths(digests: Map<string, string>, monthStart: Date, timeZone: string): Map<string, string> {
    const current = formatSiteDate(monthStart, timeZone).slice(0, 7);
    return new Map([...digests].filter(([month]) => month < current));
}

/** Site-local years with at least one analysed day, oldest first. */
function analysedYears(digests: Map<string, string>): number[] {
    return [...new Set([...digests.keys()].map(month => Number(month.slice(0, 4))))].sort((a, b) => a - b);
}

interface HealthProgress {
    healthYears: SolarHealthYearCache;
    computedYears: number;
    cachedYears: number;
    totalYears: number;
}

type IncrementalHealthResult = HealthProgress & (
    | { complete: false }
    | {
        complete: true;
        /** Time in `solar_health_finish`; absent when it did not run. */
        finishMs?: number;
        solarHealth: Awaited<ReturnType<typeof finishSolarHealthWasm>> | null;
        unavailable: 'no_layout' | 'no_history' | null;
    }
);

export async function evaluateSolarHealthIncremental(params: {
    /** Completed months only (see `completedMonths`). */
    digests: Map<string, string>;
    loader: AnalysisYearLoader;
    layout: SiteSolarLayoutRow;
    timeZone: string;
    /** The current site-local month's start: days from here on are left out, and the finish runs as of it. */
    now: Date;
    weather: SolarHealthWeather | null;
    existingCache: SolarHealthYearCache | null;
    budget: WorkBudget;
}): Promise<IncrementalHealthResult> {
    const { digests, loader, layout, timeZone, now, weather, existingCache, budget } = params;
    const yearEntries = analysedYears(digests);
    const nextCache: Record<string, SolarHealthYearCacheEntry> = {};
    const outputs: SolarHealthYearOutput[] = [];
    let computedYears = 0;
    let cachedYears = 0;

    const progress = (): HealthProgress => ({
        healthYears: { years: nextCache }, computedYears, cachedYears, totalYears: yearEntries.length,
    });
    const unavailable = (reason: 'no_layout' | 'no_history'): IncrementalHealthResult => ({
        ...progress(), complete: true, solarHealth: null, unavailable: reason,
    });

    // Check each key once and retain valid later years when the work budget runs out.
    const years = yearEntries.map(year => ({
        year, key: computeYearCacheKey(year, digests, layout, timeZone, weather),
        cached: existingCache?.years?.[String(year)],
    }));
    for (const { year, key: yearKey, cached } of years) {
        const keyStr = String(year);
        if (cached && cached.key === yearKey) {
            nextCache[keyStr] = cached;
            if (cached.output) outputs.push(cached.output);
            cachedYears++;
            continue;
        }
        if (!budget.allows(cached?.ms ?? DEFAULT_HEALTH_YEAR_MS)) {
            for (const entry of years) {
                if (entry.year > year && entry.cached?.key === entry.key) {
                    nextCache[String(entry.year)] = entry.cached;
                }
            }
            return { complete: false, ...progress() };
        }
        checkIoDeadline();
        await yieldToEventLoop();
        const yearStarted = performance.now();
        try {
            const output = await evaluateSolarHealthYearWasm(
                makeSolarHealthYearWasmInputFromFlows(
                    year, (await loader.year(year)).filter(day => day.dayStart < +now / 1000), layout, timeZone, weather ?? undefined,
                ),
            );
            nextCache[keyStr] = { key: yearKey, output, ms: performance.now() - yearStarted };
            outputs.push(output);
        } catch (error) {
            if (!(error instanceof PWUsageCoreWasmError)) throw error;
            if (error.code === 'no_solar_reference') {
                return unavailable('no_layout');
            }
            if (error.code !== 'no_history') throw error;
            nextCache[keyStr] = { key: yearKey, output: null, ms: performance.now() - yearStarted };
        }
        computedYears++;
    }

    if (!outputs.length) {
        return unavailable('no_history');
    }

    checkIoDeadline();
    try {
        const finishStarted = performance.now();
        const solarHealth = await finishSolarHealthWasm(
            makeSolarHealthFinishWasmInput(outputs, layout, timeZone, now, weather ?? undefined),
        );
        return {
            complete: true,
            finishMs: performance.now() - finishStarted,
            solarHealth,
            unavailable: null,
            ...progress(),
        };
    } catch (error) {
        if (!(error instanceof PWUsageCoreWasmError)) throw error;
        if (error.code === 'no_solar_reference') {
            return unavailable('no_layout');
        }
        if (error.code === 'no_history') {
            return unavailable('no_history');
        }
        throw error;
    }
}
