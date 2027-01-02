import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { pool } from '@/lib/db';
import { Importer, planMissingWindows } from '@/lib/importer';
import { readMobileHistoryRevision } from '@/lib/mobile-history-revision';
import { historyReadStatsFields, newHistoryReadStats } from '@/lib/history-read-stats';
import { readEnergyHistoryDays } from '@/lib/history-day-reads';
import { isFullHistoryEnabled } from '@/features/full-history/server/opt-in';
import { FULL_HISTORY_FREE_FILL_DAYS } from '@/features/full-history/contracts/history-access-contract';
import { SiteRepo } from '@/lib/site-repo';
import { siteHistoryStart } from '@/lib/site-history-start';
import { TeslaRateLimitError } from '@/lib/tesla-fleet-errors';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { dayRecordJson } from '@/lib/day-records';
import { setRequestMetrics } from '@/lib/observability';
import type { FillRequest } from '../domain/day-page';
import { settledEmptyDays } from './read-day-page';

const FILL_BUDGET = { maxWindows: 3, maxTimeMs: 15000 };

async function periodRevision(siteId: string, period: FillRequest['period']) {
    if (!period) return {};
    try {
        const { revision } = await readMobileHistoryRevision(siteId, period.start, period.end);
        return { historyRevision: revision };
    } catch (error) {
        console.warn('[site-days] history revision unavailable:', error);
        return {};
    }
}

export async function fillDayPage(siteId: string, { from, days, period }: FillRequest) {
    const changedDaysSet = new Set<string>();
    const progress = async () => ({
        changedDays: Array.from(changedDaysSet),
        ...await periodRevision(siteId, period),
    });
    try {
        const repo = new SiteRepo();
        const site = await repo.getSite(siteId);
        if (!site) return { kind: 'missing' } as const;
        const timeZone = site.timezone;

        const today = Temporal.PlainDate.from(formatSiteDate(new Date(), timeZone));
        const until = from.add({ days });
        if (Temporal.PlainDate.compare(until, today) > 0) return { kind: 'future' } as const;

        const historyStart = siteHistoryStart(site.installed, await repo.getHistoryBackfillFrom(siteId), timeZone);

        const start = parseSiteLocalDateToMidnight(from.toString(), timeZone);
        const end = parseSiteLocalDateToMidnight(until.toString(), timeZone);
        let status: 'complete' | 'partial' | 'busy' = 'complete';
        if (Temporal.PlainDate.compare(until, historyStart) > 0) {
            const importFromDay = Temporal.PlainDate.compare(from, historyStart) < 0 ? historyStart : from;
            // Beyond the free year, only a site that opted in (or is already walking) may import from Tesla.
            const freeFrom = today.subtract({ days: FULL_HISTORY_FREE_FILL_DAYS });
            if (Temporal.PlainDate.compare(importFromDay, freeFrom) < 0 && !(await isFullHistoryEnabled(pool, siteId))) {
                return { kind: 'locked' } as const;
            }
            const importFrom = parseSiteLocalDateToMidnight(importFromDay.toString(), timeZone);
            const missing = await planMissingWindows(site, importFrom, end);
            if (missing.length > 0) {
                const client = await createTeslaClientForSite(siteId, { rateLimit: 'surface' });
                if (!client) return { kind: 'reconnect' } as const;
                const result = await new Importer(client).ensureDataForRange(siteId, importFrom, end, undefined, {
                    ...FILL_BUDGET,
                    onDayChanged: dayStart => { changedDaysSet.add(formatSiteDate(dayStart, timeZone)); },
                });
                // A busy lock answers 0 of 0 without completing; an empty plan is 0 of 0 complete.
                status = result.complete ? 'complete' : result.totalWindows === 0 ? 'busy' : 'partial';
                for (const dayStart of result.changedDays ?? []) {
                    changedDaysSet.add(formatSiteDate(dayStart, timeZone));
                }
            }
        }
        const stats = newHistoryReadStats();
        const rows = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince: null, limit: days, stats });
        setRequestMetrics({ ...historyReadStatsFields(stats), days: rows.length, changedDays: changedDaysSet.size });
        const settledEmptyStarts = await settledEmptyDays({ siteId, start, end });
        return { kind: 'filled', body: {
            version: 1, timeZone, status, historyStart: historyStart.toString(),
            ...await progress(),
            days: rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts)),
        } } as const;
    } catch (error) {
        if (error instanceof TeslaRateLimitError) {
            return { kind: 'limited', retryAt: error.retryAt, retryAfterSource: error.retryAfterSource, ...await progress() } as const;
        }
        throw error;
    }
}
