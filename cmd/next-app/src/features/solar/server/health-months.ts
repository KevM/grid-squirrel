import { pool } from '@/lib/db';
import { errorFields, logEvent } from '@/lib/observability';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';

// A checkpoint can revise an older month even when the latest is already present.
export async function recordHealthMonths(
    siteId: string, solarHealth: NonNullable<SolarAnalysisSnapshot['solarHealth']>, computedAt: string,
): Promise<void> {
    const months = solarHealth.trend.months;
    const latest = months.reduce<(typeof months)[number] | null>(
        (last, m) => (!last || m.year * 12 + m.month > last.year * 12 + last.month ? m : last), null);
    if (!latest) return;
    try {
        await recordSolarHealthMonths(siteId, months, {
            year: latest.year, month: latest.month,
            scoreVsNew: solarHealth.score?.scoreVsNew ?? null,
            agingPercentPerYear: solarHealth.trend.agingPercentPerYear ?? null,
        }, computedAt);
    } catch (error) {
        // The snapshot is already published; the next publish writes the months again.
        logEvent('warn', 'solar-analysis.months-failed', { siteId, error: errorFields(error) });
    }
}

interface SolarHealthMonthInput {
    year: number;
    month: number;
    factor: number;
    clearDays: number;
}

/** The overall result as of the latest completed month, kept on that month's row. */
interface SolarHealthCheckpointInput {
    year: number;
    month: number;
    scoreVsNew: number | null;
    agingPercentPerYear: number | null;
}

/**
 * Upserts each month's Solar Health factor (`trend.months`, which spans the whole stored history,
 * so the first write fills past months too) and stores the overall score on the latest month's row.
 * Earlier months keep the score recorded when they were the latest.
 */
export async function recordSolarHealthMonths(
    siteId: string, months: SolarHealthMonthInput[], checkpoint: SolarHealthCheckpointInput, computedAt: string,
): Promise<number> {
    if (!months.length) return 0;
    // Keep a delayed writer from replacing a newer publication. Lock the snapshot
    // for the duration of this statement so publication cannot race the upsert.
    const result = await pool.query(`
        WITH published AS (
            SELECT site_id FROM "SolarAnalysisSnapshot"
            WHERE site_id = $1 AND result->>'computedAt' = $10
            FOR SHARE
        )
        INSERT INTO "SolarHealthMonth" AS stored (site_id, month, factor, clear_days, score_vs_new, aging_percent_per_year, updated_at)
        SELECT $1, make_date(m.year, m.month, 1), m.factor, m.clear_days,
            CASE WHEN m.year = $5 AND m.month = $6 THEN $7::float8 END,
            CASE WHEN m.year = $5 AND m.month = $6 THEN $8::float8 END,
            now()
        FROM unnest($2::int[], $3::int[], $4::float8[], $9::int[]) AS m(year, month, factor, clear_days)
        CROSS JOIN published
        ON CONFLICT (site_id, month) DO UPDATE SET
            factor = EXCLUDED.factor, clear_days = EXCLUDED.clear_days, updated_at = EXCLUDED.updated_at,
            score_vs_new = COALESCE(EXCLUDED.score_vs_new, stored.score_vs_new),
            aging_percent_per_year = COALESCE(EXCLUDED.aging_percent_per_year, stored.aging_percent_per_year)
        WHERE stored.factor IS DISTINCT FROM EXCLUDED.factor
           OR stored.clear_days IS DISTINCT FROM EXCLUDED.clear_days
           OR (EXCLUDED.score_vs_new IS NOT NULL AND stored.score_vs_new IS DISTINCT FROM EXCLUDED.score_vs_new)
           OR (EXCLUDED.aging_percent_per_year IS NOT NULL AND stored.aging_percent_per_year IS DISTINCT FROM EXCLUDED.aging_percent_per_year)
    `, [
        siteId, months.map(m => m.year), months.map(m => m.month), months.map(m => m.factor),
        checkpoint.year, checkpoint.month, checkpoint.scoreVsNew, checkpoint.agingPercentPerYear,
        months.map(m => m.clearDays), computedAt,
    ]);
    return result.rowCount ?? 0;
}
