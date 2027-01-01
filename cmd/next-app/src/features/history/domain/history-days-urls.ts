import { addCalendarDays } from '@/lib/calendar-day';
import { formatSiteDate } from '@/lib/date-utils';

/** Before any Powerwall history. */
export const HISTORY_EARLIEST_DATE = '2015-01-01';

/** The first date History offers: the site-local install day (clamped to fresh_history_start when newer), or the earliest Powerwall date without one. */
export function historyEarliestDate(
    installed: Date | null | undefined,
    timeZone: string,
    freshHistoryStart?: Date | null,
): string {
    const floor = freshHistoryStart && (!installed || freshHistoryStart > installed)
        ? freshHistoryStart
        : installed;
    return floor ? formatSiteDate(floor, timeZone) : HISTORY_EARLIEST_DATE;
}

export type HistoryDisplayMode = 'SITE' | 'BROWSER';

/**
 * The first date History lets you pick. In browser mode a browser behind the site's timezone sees the
 * install day's first readings on the day before it, so that day is allowed too.
 */
export function historyPickerMinDate(earliestDate: string, displayMode: HistoryDisplayMode): string {
    return displayMode === 'BROWSER' ? addCalendarDays(earliestDate, -1) : earliestDate;
}

function historyDaysRange(date: string, displayMode: HistoryDisplayMode): { from: string; to: string } {
    // A browser-local day can straddle two site-local days, so browser mode reads one either side.
    return displayMode === 'BROWSER' ? { from: addCalendarDays(date, -1), to: addCalendarDays(date, 1) } : { from: date, to: date };
}

/** The `/days` read behind one History date. Neighbour prefetches use the same URLs so they hit the browser cache. */
export function historyDaysUrl(siteId: string, date: string, displayMode: HistoryDisplayMode): string {
    const { from, to } = historyDaysRange(date, displayMode);
    return `/api/site/${encodeURIComponent(siteId)}/days?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`;
}

/**
 * The previous and next dates' reads, for instant arrow navigation. A range that reaches the site's today
 * is skipped: the server never lets a browser reuse it, so a prefetch would only cost a request.
 */
export function neighbourHistoryDaysUrls(
    siteId: string, date: string, displayMode: HistoryDisplayMode, siteToday: string, earliestDate = HISTORY_EARLIEST_DATE,
): string[] {
    return [addCalendarDays(date, -1), addCalendarDays(date, 1)]
        .filter(neighbour => neighbour >= earliestDate && historyDaysRange(neighbour, displayMode).to < siteToday)
        .map(neighbour => historyDaysUrl(siteId, neighbour, displayMode));
}
