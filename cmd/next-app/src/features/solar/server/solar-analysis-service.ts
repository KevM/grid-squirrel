import { readInputs } from './analysis-inputs';
import { evaluateAnalysis } from './analysis-phases';
import { RefreshBudget } from './analysis-budget';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, logEvent } from '@/lib/observability';
import { recordHealthMonths } from './health-months';
import {
    claimSolarAnalysis, finishSolarAnalysis, type SolarAnalysisClaim,
} from './solar-analysis-repo';

const RECHECK_SECONDS = 3600;
const RETRY_SECONDS = 900;
const CHECKPOINT_RETRY_SECONDS = 10;

async function refresh(claim: SolarAnalysisClaim, now: Date) {
    const siteId = claim.site_id;
    const started = performance.now();
    const budget = new RefreshBudget(started);
    const inputs = await readInputs(siteId, now);
    const { revision } = inputs;
    if (claim.revision === revision) {
        await finishSolarAnalysis(claim, RECHECK_SECONDS);
        return;
    }

    const { result, stats, caches } = await evaluateAnalysis(siteId, inputs, now, budget);
    const fields = () => ({ siteId, durationMs: performance.now() - started, ...stats });
    if (!result) {
        // Never publish part of a refresh: keep the work done so far and resume shortly.
        const saved = await finishSolarAnalysis(claim, CHECKPOINT_RETRY_SECONDS, caches);
        logEvent('info', 'solar-analysis.checkpoint', { ...fields(), saved });
        return;
    }

    // Compare the derived inputs again before publishing. The lease also prevents an expired worker
    // from replacing a snapshot after another worker has claimed the site. The caches are still kept:
    // their keys describe the rows that were read.
    if ((await readInputs(siteId, now)).revision !== revision) {
        await finishSolarAnalysis(claim, 60, caches);
        return;
    }
    const weatherComplete = result.weatherComplete !== false;
    const saved = await finishSolarAnalysis(claim, weatherComplete ? RECHECK_SECONDS : RETRY_SECONDS, {
        revision: weatherComplete ? revision : `weather-pending:${revision}`,
        result, ...caches,
    });
    logEvent('info', 'solar-analysis.refresh', {
        ...fields(), saved, resultBytes: Buffer.byteLength(JSON.stringify(result)),
    });
    if (saved && result.solarHealth) await recordHealthMonths(siteId, result.solarHealth, result.computedAt);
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
