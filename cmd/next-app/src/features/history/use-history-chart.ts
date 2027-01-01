import { useEffect, useState } from 'react';
import { todayDateStrInTimeZone } from '@/lib/format-utils';
import type { DayRecordJson } from '@/lib/day-records';
import { subscribeToHistoryChanges } from '@/features/site-state/history-events';
import { changedDaysTouchDate } from './domain/day-ranges';
import { historyDaysUrl, neighbourHistoryDaysUrls, type HistoryDisplayMode } from './domain/history-days-urls';
import { mapDaysToHistoryView } from './domain/history-chart';

interface SiteDaysResponse {
    version: number;
    timeZone: string;
    days: DayRecordJson[];
    nextFrom: string | null;
    /** First site-local day that can hold data; Tesla has nothing before it. */
    historyStart?: string;
}

/**
 * Warm the browser cache with a neighbouring date's read. The body is read to the end so the browser
 * stores the whole response; failures are ignored (the navigation simply fetches again).
 */
function prefetchDays(url: string): void {
    fetch(url)
        .then(res => (res.ok ? res.arrayBuffer() : null))
        .catch(() => undefined);
}

interface ChartRequest {
    siteId: string;
    date: string;
    displayMode: HistoryDisplayMode;
    siteTimezone: string;
    minDate: string;
    live: boolean;
}

const empty = { points: [], status: null, totals: null, historyStart: null };

async function readChart(url: string, date: string, mode: HistoryDisplayMode, refresh: boolean) {
    const res = refresh ? await fetch(url, { cache: 'no-cache' }) : await fetch(url);
    if (!res.ok) throw new Error('Failed to fetch day records');
    const json: SiteDaysResponse = await res.json();
    return { ...mapDaysToHistoryView(json.days ?? [], date, mode), historyStart: json.historyStart ?? null };
}

export function useHistoryChart({ siteId, date, displayMode, siteTimezone, minDate, live }: ChartRequest) {
    const url = historyDaysUrl(siteId, date, displayMode);
    const [result, setResult] = useState<{ url: string; view: Awaited<ReturnType<typeof readChart>> | null }>();

    useEffect(() => {
        if (!siteId) return;
        let revision = 0;
        async function load(refresh: boolean) {
            const request = ++revision;
            try {
                const view = await readChart(url, date, displayMode, refresh);
                if (request !== revision) return;
                setResult({ url, view });
                if (!refresh) {
                    const today = todayDateStrInTimeZone(siteTimezone);
                    for (const neighbour of neighbourHistoryDaysUrls(siteId, date, displayMode, today, minDate)) {
                        prefetchDays(neighbour);
                    }
                }
            } catch (error) {
                if (request !== revision) return;
                console.error(error);
                // A refresh failure can retain a chart only for this exact selection.
                setResult(previous => refresh && previous?.url === url ? previous : { url, view: null });
            }
        }

        void load(false);
        const unsubscribe = subscribeToHistoryChanges(siteId, days => {
            if (changedDaysTouchDate(days, date)) void load(true);
        });
        const timer = live ? setInterval(() => void load(true), 300_000) : undefined;
        return () => {
            revision++;
            unsubscribe();
            clearInterval(timer);
        };
    }, [siteId, url, date, displayMode, siteTimezone, minDate, live]);

    const current = result?.url === url ? result : undefined;
    return { ...(current?.view ?? empty), loading: !current, readFailed: current?.view === null };
}
