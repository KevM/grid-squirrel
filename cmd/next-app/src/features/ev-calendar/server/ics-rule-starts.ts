import { Temporal } from '@js-temporal/polyfill';
import type { IcsDateValue } from './ics-time';
import type { Rule } from './ics-rule';
import { inWindow, type CalendarWindow } from './calendar-window';

export const MAX_RULE_ITERATIONS = 1_000;
const ALL_MONTHS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12];

function weekStartOf(date: Temporal.PlainDate, weekStart: number): Temporal.PlainDate {
    return date.subtract({ days: (date.dayOfWeek - weekStart + 7) % 7 });
}

function monthDays(year: number, month: number, rule: Rule, fallbackDay: number): Temporal.PlainDate[] {
    const first = Temporal.PlainDate.from({ year, month, day: 1 });
    const days = first.daysInMonth;
    const resolveMonthDay = (day: number) => (day > 0 ? day : days + day + 1);
    let candidates: number[];
    if (rule.byDay.length > 0) {
        candidates = [];
        for (const { weekday, ordinal } of rule.byDay) {
            const firstOfWeekday = 1 + ((weekday - first.dayOfWeek + 7) % 7);
            const all: number[] = [];
            for (let day = firstOfWeekday; day <= days; day += 7) all.push(day);
            if (ordinal === null) candidates.push(...all);
            else {
                const pick = ordinal > 0 ? all[ordinal - 1] : all[all.length + ordinal];
                if (pick !== undefined) candidates.push(pick);
            }
        }
        if (rule.byMonthDay.length > 0) {
            const allowed = new Set(rule.byMonthDay.map(resolveMonthDay));
            candidates = candidates.filter(day => allowed.has(day));
        }
    } else if (rule.byMonthDay.length > 0) {
        candidates = rule.byMonthDay.map(resolveMonthDay);
    } else {
        candidates = [fallbackDay];
    }
    return [...new Set(candidates)]
        .filter(day => day >= 1 && day <= days)
        .sort((a, b) => a - b)
        .map(day => first.with({ day }));
}

/** Dates for the period starting at `periodIndex` intervals after the first, after BYSETPOS. */
function periodDates(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate[] {
    const dates = periodCandidates(rule, anchor, periodIndex);
    if (rule.bySetPos.length === 0) return dates;
    const picked = rule.bySetPos
        .map(position => dates[position > 0 ? position - 1 : dates.length + position])
        .filter((date): date is Temporal.PlainDate => date !== undefined);
    return [...new Map(picked.map(date => [date.toString(), date])).values()].sort(Temporal.PlainDate.compare);
}

/** Candidate dates (sorted) for one period, before BYSETPOS. */
function periodCandidates(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate[] {
    const step = periodIndex * rule.interval;
    const monthAllowed = (date: Temporal.PlainDate) => rule.byMonth.length === 0 || rule.byMonth.includes(date.month);
    switch (rule.freq) {
        case 'DAILY': {
            const date = anchor.add({ days: step });
            const dayAllowed = rule.byDay.length === 0 || rule.byDay.some(d => d.weekday === date.dayOfWeek);
            const monthDayAllowed = rule.byMonthDay.length === 0
                || rule.byMonthDay.some(d => (d > 0 ? d : date.daysInMonth + d + 1) === date.day);
            return monthAllowed(date) && dayAllowed && monthDayAllowed ? [date] : [];
        }
        case 'WEEKLY': {
            const weekStart = weekStartOf(anchor, rule.weekStart).add({ weeks: step });
            const weekdays = rule.byDay.length > 0 ? rule.byDay.map(d => d.weekday) : [anchor.dayOfWeek];
            return [...new Set(weekdays)]
                .map(weekday => weekStart.add({ days: (weekday - rule.weekStart + 7) % 7 }))
                .filter(monthAllowed)
                .sort(Temporal.PlainDate.compare);
        }
        case 'MONTHLY': {
            const month = anchor.with({ day: 1 }).add({ months: step });
            if (!monthAllowed(month)) return [];
            return monthDays(month.year, month.month, rule, anchor.day);
        }
        case 'YEARLY': {
            const year = anchor.year + step;
            // Without BYMONTH, BYDAY or BYMONTHDAY apply to every month of the year (RFC 5545 §3.3.10);
            // with neither, the rule repeats on DTSTART's month and day.
            const everyMonth = rule.byDay.length > 0 || rule.byMonthDay.length > 0;
            const months = rule.byMonth.length > 0
                ? [...rule.byMonth].sort((a, b) => a - b)
                : everyMonth ? ALL_MONTHS : [anchor.month];
            return months.flatMap(month => monthDays(year, month, rule, anchor.day));
        }
    }
}

/** First calendar day of a period, for the window-end stop check. */
function periodStart(rule: Rule, anchor: Temporal.PlainDate, periodIndex: number): Temporal.PlainDate {
    const step = periodIndex * rule.interval;
    switch (rule.freq) {
        case 'DAILY': return anchor.add({ days: step });
        case 'WEEKLY': return weekStartOf(anchor, rule.weekStart).add({ weeks: step });
        case 'MONTHLY': return anchor.with({ day: 1 }).add({ months: step });
        case 'YEARLY': return anchor.with({ month: 1, day: 1 }).add({ years: step });
    }
}

/** Whole periods from the anchor to `date`, so rules without COUNT can skip history. */
function periodsUntil(rule: Rule, anchor: Temporal.PlainDate, date: Temporal.PlainDate): number {
    switch (rule.freq) {
        case 'DAILY': return anchor.until(date, { largestUnit: 'days' }).days;
        case 'WEEKLY': return Math.floor(weekStartOf(anchor, rule.weekStart).until(weekStartOf(date, rule.weekStart), { largestUnit: 'days' }).days / 7);
        case 'MONTHLY': return (date.year - anchor.year) * 12 + (date.month - anchor.month);
        case 'YEARLY': return date.year - anchor.year;
    }
}

function isAfterUntil(start: Temporal.ZonedDateTime, until: IcsDateValue | null): boolean {
    if (!until) return false;
    if (until.kind === 'date') return Temporal.PlainDate.compare(start.toPlainDate(), until.date) > 0;
    if (until.utc) return Temporal.Instant.compare(start.toInstant(), until.local.toZonedDateTime('UTC').toInstant()) > 0;
    return Temporal.PlainDateTime.compare(start.toPlainDateTime(), until.local) > 0;
}

/**
 * Original start times of a recurring master within the window, honoring COUNT and UNTIL from
 * DTSTART. The capped flag reports when iteration stopped at the limit.
 */
export function ruleStarts(
    rule: Rule,
    dtstart: Temporal.ZonedDateTime,
    window: CalendarWindow,
    zone: string,
    /** DTSTART's written time; differs from `dtstart` when DTSTART itself falls in a DST gap. */
    time: Temporal.PlainTime = dtstart.toPlainTime(),
): { starts: Temporal.ZonedDateTime[]; capped: boolean } {
    const anchor = dtstart.toPlainDate();
    const windowStartDate = window.start.toZonedDateTimeISO(zone).toPlainDate();
    const windowEndDate = window.end.toZonedDateTimeISO(zone).toPlainDate();
    const starts: Temporal.ZonedDateTime[] = [];
    // DTSTART is always the first instance, even when the rule would not generate it.
    let emitted = 1;
    if (inWindow(dtstart, window)) starts.push(dtstart);

    let period = 0;
    if (rule.count === null && Temporal.PlainDate.compare(windowStartDate, anchor) > 0) {
        // Back one extra period so events that straddle the window start are not skipped.
        period = Math.max(0, Math.floor(periodsUntil(rule, anchor, windowStartDate) / rule.interval) - 1);
    }
    for (let iterations = 0; iterations < MAX_RULE_ITERATIONS; iterations += 1, period += 1) {
        const dates = periodDates(rule, anchor, period);
        for (const date of dates) {
            if (Temporal.PlainDate.compare(date, windowEndDate) > 0) return { starts, capped: false };
            const wallClock = date.toPlainDateTime(time);
            const start = wallClock.toZonedDateTime(zone, { disambiguation: 'compatible' });
            // A time skipped by a spring-forward change does not exist: RFC 5545 ignores the instance
            // and does not count it toward COUNT.
            if (!start.toPlainDateTime().equals(wallClock)) continue;
            if (Temporal.ZonedDateTime.compare(start, dtstart) <= 0) continue;
            if (isAfterUntil(start, rule.until)) return { starts, capped: false };
            if (rule.count !== null && emitted >= rule.count) return { starts, capped: false };
            emitted += 1;
            if (inWindow(start, window)) starts.push(start);
        }
        // Each period moves forward at least a day, so this bounds rules whose dates are all filtered out.
        if (Temporal.PlainDate.compare(periodStart(rule, anchor, period), windowEndDate) > 0) {
            return { starts, capped: false };
        }
    }
    return { starts, capped: true };
}
