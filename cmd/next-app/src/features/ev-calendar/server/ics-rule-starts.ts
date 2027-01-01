import { periodDates, periodStart, periodsUntil } from './ics-rule-dates';
import { Temporal } from '@js-temporal/polyfill';
import type { IcsDateValue } from './ics-time';
import type { Rule } from './ics-rule';
import { inWindow, type CalendarWindow } from './calendar-window';

export const MAX_RULE_ITERATIONS = 1_000;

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
        // Stop before generating a full period, including rules that filter out every date.
        const first = periodStart(rule, anchor, period);
        if (Temporal.PlainDate.compare(first, windowEndDate) > 0) return { starts, capped: false };
        const dates = periodDates(rule, anchor, first);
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
    }
    return { starts, capped: true };
}
