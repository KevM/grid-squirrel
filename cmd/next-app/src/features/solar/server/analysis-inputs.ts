import { billingColumnSql } from '@/lib/utility-service-billing';
import { hashValue } from './analysis-cache-key';
import { pool } from '@/lib/db';
import { formatSiteDate } from '@/lib/date-utils';
import { HAS_SAMPLES_SQL } from '@/lib/energy-history/day-sql';
import type { SolarAnalysisSnapshot } from '../contracts/solar-analysis-contract';
import { SolarLayoutRepo } from './solar-layout-repo';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';

const MODEL_VERSION = 2;

export async function readInputs(siteId: string, now: Date) {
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
        timelineOps.getTimeline(siteId, null),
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

export function analysisHistoryCoverage(outcome: string | null): SolarAnalysisSnapshot['historyCoverage'] {
    switch (outcome) {
        case 'finished': return 'complete';
        case 'finished-unverified': return 'partial';
        case 'no-tokens': return 'reconnect';
        case null: return 'partial';
        default: return 'loading';
    }
}

export type AnalysisInputs = Awaited<ReturnType<typeof readInputs>>;
