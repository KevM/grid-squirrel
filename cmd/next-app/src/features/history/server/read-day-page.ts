import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { dayRecordJson, withMissingDays } from '@/lib/day-records';
import {
    DAY_RECORDS_VARY, dayRecordsCacheControl, dayRecordsEtag, ifNoneMatchMatches, versionsMatchRows,
} from '@/lib/day-records-http-cache';
import { pool } from '@/lib/db';
import { CompactHistoryStore } from '@/lib/energy-history/compact-history-store';
import { historyReadStatsFields, newHistoryReadStats } from '@/lib/history-read-stats';
import { readEnergyHistoryDays } from '@/lib/history-day-reads';
import { SiteRepo } from '@/lib/site-repo';
import { siteHistoryStart } from '@/lib/site-history-start';
import { setRequestMetrics } from '@/lib/observability';
import { PAGE_DAYS, planDayPage } from '../domain/day-page';

interface Range { siteId: string; timeZone: string; start: Date; end: Date }

export async function settledEmptyDays({ siteId, start, end }: Omit<Range, 'timeZone'>) {
    const states = await new CompactHistoryStore(pool).getEmptyDays(siteId, start, end, new Date());
    return new Set(states.filter(state => state.settled).map(state => +state.dayStart));
}

export async function readDayPage(siteId: string, search: URLSearchParams, ifNoneMatch: string | null) {
    const repo = new SiteRepo();
    const site = await repo.getSite(siteId);
    if (!site) return { kind: 'missing' } as const;
    const timeZone = site.timezone;
    const today = Temporal.PlainDate.from(formatSiteDate(new Date(), timeZone));
    const page = planDayPage(search, today);
    if (page.kind === 'invalid') return page;
    if (page.kind === 'changes') {
        const range = dayBounds(siteId, timeZone, page.from, page.through);
        return { kind: 'page', headers: undefined, body: await readChangedDays({ ...range, changedSince: page.changedSince }) } as const;
    }

    const historyStart = siteHistoryStart(site.installed, await repo.getHistoryBackfillFrom(siteId), timeZone).toString();
    if (page.kind === 'future') {
        return { kind: 'page', headers: undefined, body: { version: 1, timeZone, historyStart, days: [], nextFrom: null } } as const;
    }
    const { from, through: windowEnd, nextFrom } = page;
    const { start, end } = dayBounds(siteId, timeZone, from, windowEnd);
    // Row metadata only: enough for the ETag, so a matching revalidation never reads a payload.
    const versions = await new CompactHistoryStore(pool).getDayVersions(siteId, start, end, new Date());
    const etag = dayRecordsEtag({ siteId, timeZone, from: from.toString(), through: windowEnd.toString(), nextFrom, historyStart, versions });
    const cacheHeaders = {
        'Cache-Control': dayRecordsCacheControl({ from: from.toString(), through: windowEnd.toString(), today: today.toString(), versions }),
        ETag: etag,
        Vary: DAY_RECORDS_VARY,
    };
    if (ifNoneMatchMatches(ifNoneMatch, etag)) {
        setRequestMetrics({ notModified: true, storedDays: versions.length, responseBytes: 0 });
        return { kind: 'unchanged', headers: cacheHeaders } as const;
    }

    const stats = newHistoryReadStats();
    const rows = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince: null, limit: PAGE_DAYS, stats });
    setRequestMetrics(historyReadStatsFields(stats));
    const settledEmptyStarts = new Set(versions.filter(v => v.settledEmpty).map(v => +v.dayStart));
    const days = withMissingDays(rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts)), from.toString(), windowEnd.toString(), timeZone);
    setRequestMetrics({ days: days.length, storedDays: rows.length });
    // A day rewritten between the two reads: serve this body, but never under an ETag it does not match.
    const consistent = versionsMatchRows(versions, rows);
    return { kind: 'page', body: { version: 1, timeZone, historyStart, days, nextFrom },
        headers: consistent ? cacheHeaders : undefined } as const;
}

function dayBounds(siteId: string, timeZone: string, from: Temporal.PlainDate, through: Temporal.PlainDate): Range {
    return {
        siteId, timeZone,
        start: parseSiteLocalDateToMidnight(from.toString(), timeZone),
        end: parseSiteLocalDateToMidnight(through.add({ days: 1 }).toString(), timeZone),
    };
}

/** Incremental sync pages by stored rows across the full range, without synthesizing missing days. */
async function readChangedDays(params: Range & { changedSince: Date }) {
    const { siteId, timeZone, start, end, changedSince } = params;
    const stats = newHistoryReadStats();
    // One more than a page reveals whether a next page exists.
    const read = await readEnergyHistoryDays({ siteId, timeZone, from: start, end, changedSince, limit: PAGE_DAYS + 1, stats });
    setRequestMetrics(historyReadStatsFields(stats));
    const rows = read.slice(0, PAGE_DAYS);
    let nextFrom: string | null = null;
    if (read.length > PAGE_DAYS) {
        const lastDay = formatSiteDate(rows[rows.length - 1].dayStart, timeZone);
        nextFrom = Temporal.PlainDate.from(lastDay).add({ days: 1 }).toString();
    }
    const settledEmptyStarts = await settledEmptyDays(params);
    const days = rows.map(day => dayRecordJson(day, timeZone, settledEmptyStarts));
    setRequestMetrics({ days: days.length, storedDays: rows.length });
    return { version: 1, timeZone, days, nextFrom };
}
