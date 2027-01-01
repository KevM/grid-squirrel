import { addCalendarDays, diffDaysYmd, siteLocalDateString } from '@/lib/calendar-day';

export interface DaySlice {
    /** Site-local `YYYY-MM-DD` start date (inclusive). */
    from: string;
    /** Number of complete site-local days in `[from, from + days)`, 1..92. */
    days: number;
}

/** Server cap for `POST /api/site/[id]/days`. */
export const MAX_FILL_DAYS = 92;

/** Split `[fromYmd, untilYmd)` into contiguous slices of at most `MAX_FILL_DAYS` days. */
export function chunkDayRange(fromYmd: string, untilYmd: string, maxDays = MAX_FILL_DAYS): DaySlice[] {
    const slices: DaySlice[] = [];
    let cursor = fromYmd;
    while (cursor < untilYmd) {
        const remaining = diffDaysYmd(cursor, untilYmd);
        const days = Math.min(remaining, maxDays);
        slices.push({ from: cursor, days });
        cursor = addCalendarDays(cursor, days);
    }
    return slices;
}

/**
 * Build the ordered list of `<= 92`-day slices covering past complete days in
 * `[start, min(end, today))`, prioritizing `viewDate ± 3` days first.
 */
export function planSyncSlices(
    range: { start: Date; end: Date; viewDate?: Date },
    now: Date,
    siteTimezone?: string,
): DaySlice[] {
    const today = siteLocalDateString(now, siteTimezone);
    const startDay = siteLocalDateString(range.start, siteTimezone);
    const rawEndDay = siteLocalDateString(range.end, siteTimezone);
    // Only past complete days: POST /api/site/[id]/days requires `from + days <= today`.
    const clampedEndDay = rawEndDay < today ? rawEndDay : today;

    // Include adjacent site-local days [viewDay - 1, viewDay + 1] (clamped < today)
    // so browser-local History at a billing-cycle boundary has every overlapping site day.
    let effectiveStart = startDay;
    let effectiveUntil = clampedEndDay;
    if (range.viewDate) {
        const viewDay = siteLocalDateString(range.viewDate, siteTimezone);
        const viewMin = addCalendarDays(viewDay, -1);
        const viewMaxUntil = addCalendarDays(viewDay, 2); // inclusive viewDay + 1 -> exclusive +2
        const clampedViewUntil = viewMaxUntil < today ? viewMaxUntil : today;
        if (viewMin < clampedViewUntil) {
            if (effectiveStart >= effectiveUntil) {
                effectiveStart = viewMin;
                effectiveUntil = clampedViewUntil;
            } else {
                if (viewMin < effectiveStart) effectiveStart = viewMin;
                if (clampedViewUntil > effectiveUntil) effectiveUntil = clampedViewUntil;
            }
        }
    }

    if (effectiveStart >= effectiveUntil) return [];

    const viewDay = siteLocalDateString(range.viewDate ?? now, siteTimezone);
    const rawHotStart = addCalendarDays(viewDay, -3);
    const rawHotUntil = addCalendarDays(viewDay, 4); // inclusive viewDay + 3 -> exclusive +4

    const hotStart = rawHotStart > effectiveStart ? rawHotStart : effectiveStart;
    const hotUntil = rawHotUntil < effectiveUntil ? rawHotUntil : effectiveUntil;

    if (hotStart < hotUntil) {
        return [
            ...chunkDayRange(hotStart, hotUntil),
            ...chunkDayRange(effectiveStart, hotStart),
            ...chunkDayRange(hotUntil, effectiveUntil),
        ];
    }

    return chunkDayRange(effectiveStart, effectiveUntil);
}

/** The part of `slice` from `freeFrom` on; null when the slice has no day before or no day after it. */
export function freePartOf(slice: DaySlice, freeFrom: string): DaySlice | null {
    const until = addCalendarDays(slice.from, slice.days);
    if (slice.from >= freeFrom || until <= freeFrom) return null;
    return { from: freeFrom, days: diffDaysYmd(freeFrom, until) };
}

const YMD_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Whether any changed day (an ISO site-local midnight or `YYYY-MM-DD`) can
 * affect the chart for `date` (`YYYY-MM-DD`). Allows a day either side, since
 * the chart may be drawn in the browser's time zone rather than the site's.
 */
export function changedDaysTouchDate(changedDays: string[], date: string): boolean {
    const noon = Date.parse(`${date}T12:00:00Z`);
    if (!Number.isFinite(noon)) return changedDays.length > 0;
    return changedDays.some(day => {
        const t = YMD_PATTERN.test(day) ? Date.parse(`${day}T12:00:00Z`) : Date.parse(day);
        return Number.isFinite(t) && Math.abs(t - noon) <= 2 * 86_400_000;
    });
}
