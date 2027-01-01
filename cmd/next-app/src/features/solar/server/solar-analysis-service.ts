import { billingColumnSql } from '@/lib/utility-service-billing';
import { hashValue } from './analysis-cache-key';
import { RefreshBudget } from './analysis-budget';
import { completedMonths, evaluateSolarHealthIncremental } from './solar-analysis-health';
import { pool } from '@/lib/db';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { objectStoreFromEnv } from '@/lib/history-archive/config';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, logEvent } from '@/lib/observability';
import { HAS_SAMPLES_SQL } from '@/lib/energy-history/day-sql';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';
import { AnalysisYearLoader, readMonthDigests, yearLoadStatsFields } from './solar-analysis-history';
import {
    claimSolarAnalysis, finishSolarAnalysis, hasSolarHealthMonth, readSolarAnalysisSavingsCycles, recordSolarHealthMonths, type SolarAnalysisClaim,
} from './solar-analysis-repo';
import { evaluateSavingsIncremental, type SavingsCycleCache } from './solar-analysis-savings';
import { refreshSolarAnalysisWeather, weatherLocation } from './solar-analysis-weather';
import { SolarLayoutRepo } from './solar-layout-repo';
import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';

const MODEL_VERSION = 2;
const RECHECK_SECONDS = 3600;
const RETRY_SECONDS = 900;
const CHECKPOINT_RETRY_SECONDS = 10;

async function readInputs(siteId: string, now: Date) {
    const [{ rows }, layout, timeline] = await Promise.all([
        pool.query<{ billing_start_day: number | null; first: Date | null; last: Date | null; revision: string; days: number; backfill_outcome: string | null }>(`
            SELECT ${billingColumnSql('billing_start_day', 's')}, b.last_outcome AS backfill_outcome, min(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS first,
                max(a.day_start) FILTER (WHERE ${HAS_SAMPLES_SQL('a.')}) AS last,
                count(a.day_start)::int AS days,
                md5(coalesce(string_agg(a.day_start::text || ':' || a.revision || ':' || a.status,
                    ',' ORDER BY a.day_start), '')) AS revision
            FROM "Site" s LEFT JOIN "EnergyDayArchive" a ON a.site_id = s.id AND a.status IS NOT NULL
            LEFT JOIN "SiteHistoryBackfill" b ON b.site_id = s.id
            WHERE s.id = $1 GROUP BY s.id, b.last_outcome
        `, [siteId]),
        new SolarLayoutRepo().getBySiteId(siteId),
        new TariffTimelineRepo().getTimeline(siteId, null),
    ]);
    const history = rows[0];
    if (!history) throw new Error('Missing solar analysis site');
    const day = formatSiteDate(now, timeline.timezone);
    const revision = hashValue([
        MODEL_VERSION, day, history.revision, history.backfill_outcome, history.billing_start_day, timeline.timezone, timeline.currency,
        timeline.periods, timeline.referencePeriods, timeline.battery, timeline.systemCosts, timeline.holidayDates,
        timeline.reattribution?.status, layout?.latitude, layout?.longitude, layout?.result, layout?.manualLayout,
    ]);
    return { history, layout, timeline, revision };
}

function analysisHistoryCoverage(outcome: string | null): SolarAnalysisSnapshot['historyCoverage'] {
    switch (outcome) {
        case 'finished': return 'complete';
        case 'finished-unverified': return 'partial';
        case 'no-tokens': return 'reconnect';
        case null: return 'partial';
        default: return 'loading';
    }
}

async function refresh(claim: SolarAnalysisClaim, now: Date) {
    const siteId = claim.site_id;
    const started = performance.now();
    const budget = new RefreshBudget(started);
    const { history, layout, timeline, revision } = await readInputs(siteId, now);
    if (claim.revision === revision) {
        await finishSolarAnalysis(claim, RECHECK_SECONDS);
        return;
    }

    const timeZone = timeline.timezone;
    const end = addDaysInSiteTimezone(getSiteMidnight(now, timeZone), 1, timeZone);
    // Keys come from row metadata read before any day, so a day changing mid-run can only make a key
    // stale (priced again later), never attach older numbers to a newer key.
    const digestStart = performance.now();
    const digests = history.first ? await readMonthDigests(pool, siteId, timeZone, history.first, end) : new Map<string, string>();
    const digestMs = performance.now() - digestStart;
    const loader = new AnalysisYearLoader({
        pool, siteId, timeZone, from: history.first ?? end, end, now, objects: history.first ? objectStoreFromEnv() : null,
    });
    const first = history.first;
    const last = history.last;
    const result: SolarAnalysisSnapshot = {
        computedAt: now.toISOString(),
        historyFrom: first ? formatSiteDate(first, timeZone) : null,
        historyThrough: last ? formatSiteDate(last, timeZone) : null,
        historyCoverage: analysisHistoryCoverage(history.backfill_outcome),
        weatherFrom: null, weatherThrough: null, weatherComplete: null,
        currency: timeline.currency,
        solarHealth: null, solarHealthUnavailable: null,
        savings: null, savingsUnavailable: null,
    };
    let weather = claim.weather;
    let weatherComplete = true;
    let weatherRequests = 0;
    let weatherMs = 0;
    let healthMs = 0;
    let healthFinishMs = 0;
    let computedYears = 0;
    let cachedYears = 0;
    let totalYears = 0;
    let healthYears = claim.health_years;
    let healthComplete = true;

    if (!first || !last) result.solarHealthUnavailable = 'no_history';
    else if (layout?.latitude == null || layout.longitude == null) result.solarHealthUnavailable = 'no_location';
    else if (!layout.manualLayout && !layout.result?.planes.length) result.solarHealthUnavailable = 'no_layout';
    else {
        const weatherStart = performance.now();
        const through = formatSiteDate(addDaysInSiteTimezone(now, -7, timeZone), timeZone);
        const archive = await refreshSolarAnalysisWeather(
            weatherLocation(layout.latitude, layout.longitude, timeZone),
            formatSiteDate(first, timeZone), through, weather,
        );
        weatherMs = performance.now() - weatherStart;
        weather = archive.weather;
        weatherComplete = archive.complete;
        weatherRequests = archive.requests;
        result.weatherFrom = weather?.from ?? null;
        result.weatherThrough = weather?.through ?? null;
        result.weatherComplete = archive.complete;

        const healthStart = performance.now();
        const monthStart = parseSiteLocalDateToMidnight(`${formatSiteDate(now, timeZone).slice(0, 7)}-01`, timeZone);
        const health = await evaluateSolarHealthIncremental({
            digests: completedMonths(digests, monthStart, timeZone), loader, layout, timeZone, now: monthStart, weather,
            existingCache: claim.health_years, budget: budget.phase(),
        });
        healthMs = performance.now() - healthStart;
        computedYears = health.computedYears;
        cachedYears = health.cachedYears;
        totalYears = health.totalYears;
        healthYears = health.healthYears;
        healthComplete = health.complete;
        if (health.complete) {
            healthFinishMs = health.finishMs ?? 0;
            result.solarHealth = health.solarHealth;
            result.solarHealthUnavailable = health.unavailable;
        }
    }

    let savingsMs = 0;
    let savingsFinishMs = 0;
    let savingsComplete = true;
    let savingsCycles: SavingsCycleCache | null | undefined;
    let savingsCyclesComputed = 0;
    let savingsCyclesCached = 0;
    let savingsCyclesTotal = 0;
    if (!first) result.savingsUnavailable = 'no_history';
    else if (timeline.reattribution && timeline.reattribution.status !== 'idle') result.savingsUnavailable = 'repricing';
    else if (!timeline.periods.length) result.savingsUnavailable = 'no_rate_plan';
    else if (!timeline.referencePeriods.length) result.savingsUnavailable = 'no_fixed_comparison_plan';
    else if (!healthComplete) savingsComplete = false;
    else {
        const savingsStart = performance.now();
        const trend = result.solarHealth?.trend;
        const savings = await evaluateSavingsIncremental({
            timeline, billingDay: history.billing_start_day || 1, now, first, digests,
            loadDays: (from, to) => loader.days(from, to),
            cache: await readSolarAnalysisSavingsCycles(siteId), budget: budget.phase(),
            measuredAgingPercentPerYear: trend?.agingConfidence ? trend.agingPercentPerYear : undefined,
        });
        savingsMs = performance.now() - savingsStart;
        savingsCycles = savings.cache;
        savingsCyclesComputed = savings.computed;
        savingsCyclesCached = savings.cached;
        savingsCyclesTotal = savings.total;
        savingsComplete = savings.complete;
        if (savings.complete) {
            savingsFinishMs = savings.finishMs;
            result.savings = savings.savings;
        }
    }

    const fields = () => ({
        siteId, durationMs: performance.now() - started, digestMs, ...yearLoadStatsFields(loader.stats),
        weatherMs, healthMs, healthFinishMs, savingsMs, savingsFinishMs, archiveDays: history.days, weatherRequests,
        computedYears, cachedYears, totalYears, savingsCyclesComputed, savingsCyclesCached, savingsCyclesTotal,
    });
    if (!healthComplete || !savingsComplete) {
        // Never publish part of a refresh: keep the work done so far and resume shortly.
        const saved = await finishSolarAnalysis(claim, CHECKPOINT_RETRY_SECONDS, { weather, healthYears, savingsCycles });
        logEvent('info', 'solar-analysis.checkpoint', { ...fields(), saved });
        return;
    }

    // Compare the derived inputs again before publishing. The lease also prevents an expired worker
    // from replacing a snapshot after another worker has claimed the site. The caches are still kept:
    // their keys describe the rows that were read.
    if ((await readInputs(siteId, now)).revision !== revision) {
        await finishSolarAnalysis(claim, 60, { weather, healthYears, savingsCycles });
        return;
    }
    const saved = await finishSolarAnalysis(claim, weatherComplete ? RECHECK_SECONDS : RETRY_SECONDS, {
        revision: weatherComplete ? revision : `weather-pending:${revision}`,
        result, weather, healthYears, savingsCycles,
    });
    logEvent('info', 'solar-analysis.refresh', {
        ...fields(), saved, resultBytes: Buffer.byteLength(JSON.stringify(result)),
    });
    if (saved && result.solarHealth) await recordHealthMonths(siteId, result.solarHealth, computedYears > 0);
}

/**
 * Record the published months. A computed year means a month completed or the inputs changed. The year
 * may also have been computed by an earlier refresh that checkpointed, so a latest month with no row yet
 * is recorded too.
 */
async function recordHealthMonths(
    siteId: string, solarHealth: NonNullable<SolarAnalysisSnapshot['solarHealth']>, computedYear: boolean,
): Promise<void> {
    const months = solarHealth.trend.months;
    const latest = months.reduce<(typeof months)[number] | null>(
        (last, m) => (!last || m.year * 12 + m.month > last.year * 12 + last.month ? m : last), null);
    if (!latest) return;
    try {
        if (!computedYear && await hasSolarHealthMonth(siteId, latest.year, latest.month)) return;
        await recordSolarHealthMonths(siteId, months, {
            year: latest.year, month: latest.month,
            scoreVsNew: solarHealth.score?.scoreVsNew ?? null,
            agingPercentPerYear: solarHealth.trend.agingPercentPerYear ?? null,
        });
    } catch (error) {
        // The snapshot is already published; the next publish writes the months again.
        logEvent('warn', 'solar-analysis.months-failed', { siteId, error: errorFields(error) });
    }
}

export async function refreshNextSolarAnalysis(now = new Date()) {
    const claim = await claimSolarAnalysis();
    if (!claim) return false;
    try {
        await refresh(claim, now);
    } catch (error) {
        try {
            await withIoDeadline(3_000, () => finishSolarAnalysis(claim, RETRY_SECONDS), null);
        } catch (cleanupError) {
            logEvent('warn', 'solar-analysis.cleanup-failed', {
                siteId: claim.site_id,
                error: errorFields(cleanupError),
            });
        }
        logEvent('error', 'solar-analysis.refresh-failed', { siteId: claim.site_id, error: errorFields(error) });
        throw error;
    }
    return true;
}
