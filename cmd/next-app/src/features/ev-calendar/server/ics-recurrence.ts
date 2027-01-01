import { Temporal } from '@js-temporal/polyfill';
import type { IcsEvent } from './ics-parse';
import { resolveTimeZone, zonedFrom } from './ics-time';
import { inWindow, type CalendarWindow } from './calendar-window';
import { parseRule, ruleEndedBefore } from './ics-rule';
import { applyExceptions, resolveOverrides } from './ics-exceptions';
import { ruleStarts } from './ics-rule-starts';

// Expands timed VEVENTs into concrete instances inside the forecast window, in wall-clock time
// of each event's own zone (so a 9 AM weekly meeting stays at 9 AM across DST). Recurrence is
// bounded three ways: rules without COUNT jump straight to the window, every rule stops after
// MAX_RULE_ITERATIONS periods, and the whole calendar stops at MAX_INSTANCES. Rule parts this
// expander does not implement mark the event unsupported instead of guessing.

export const MAX_INSTANCES = 2_000;

export interface EventInstance {
    event: IcsEvent;
    start: Temporal.ZonedDateTime;
    end: Temporal.ZonedDateTime;
    /** The instance's original start (its RECURRENCE-ID) as an ISO instant; stable across edits. */
    recurrenceKey: string;
}

export interface ExpansionStats {
    allDay: number;
    unsupportedRecurrence: number;
    cancelled: number;
    /** True when MAX_INSTANCES or a rule's iteration cap cut expansion short. */
    capped: boolean;
}

export interface ExpansionResult {
    instances: EventInstance[];
    stats: ExpansionStats;
}

function eventDuration(event: IcsEvent, start: Temporal.ZonedDateTime, zone: string): Temporal.Duration {
    if (event.dtend?.kind === 'datetime') {
        const end = zonedFrom(event.dtend, resolveTimeZone(event.dtend.tzid, zone));
        if (Temporal.ZonedDateTime.compare(end, start) > 0) return start.until(end, { largestUnit: 'hours' });
    }
    if (event.duration && event.duration.sign > 0) return event.duration;
    return new Temporal.Duration();
}

/**
 * Expands every timed event into instances starting inside `window`, applying RRULE, RDATE,
 * EXDATE and RECURRENCE-ID overrides. All-day and cancelled events are counted, not returned.
 */
export function expandEvents(events: readonly IcsEvent[], window: CalendarWindow): ExpansionResult {
    const stats: ExpansionStats = { allDay: 0, unsupportedRecurrence: 0, cancelled: 0, capped: false };
    const instances: EventInstance[] = [];

    // Overrides replace the master's generated instance with the same original start.
    const overridesByUid = new Map<string, IcsEvent[]>();
    const masters: IcsEvent[] = [];
    for (const event of events) {
        if (event.recurrenceId) {
            const list = overridesByUid.get(event.uid) ?? [];
            list.push(event);
            overridesByUid.set(event.uid, list);
        } else masters.push(event);
    }

    const push = (instance: EventInstance): boolean => {
        if (instances.length >= MAX_INSTANCES) {
            stats.capped = true;
            return false;
        }
        instances.push(instance);
        return true;
    };

    const emitSingle = (event: IcsEvent, recurrenceKey: Temporal.ZonedDateTime | null): boolean => {
        if (event.status === 'CANCELLED') {
            stats.cancelled += 1;
            return true;
        }
        if (event.dtstart.kind === 'date') {
            stats.allDay += 1;
            return true;
        }
        const zone = resolveTimeZone(event.dtstart.tzid, window.timeZone);
        const start = zonedFrom(event.dtstart, zone).withTimeZone(window.timeZone);
        if (!inWindow(start, window)) return true;
        const end = start.add(eventDuration(event, start, zone));
        return push({ event, start, end, recurrenceKey: (recurrenceKey ?? start).toInstant().toString() });
    };

    for (const master of masters) {
        const overrides = overridesByUid.get(master.uid) ?? [];
        overridesByUid.delete(master.uid);
        if (master.dtstart.kind === 'date') {
            stats.allDay += 1;
            continue;
        }
        if (master.status === 'CANCELLED') {
            stats.cancelled += 1;
            continue;
        }
        if (!master.rrule && master.rdates.length === 0) {
            if (!emitSingle(master, null)) return { instances, stats };
            continue;
        }
        // Ranged overrides (this and future) rewrite the rest of the series; not supported, so the
        // series is reported rather than forecast from the unedited rule.
        if (overrides.some(override => override.thisAndFuture)) {
            stats.unsupportedRecurrence += 1;
            continue;
        }

        // A UTC DTSTART repeats at the same UTC time (RFC 5545), so it expands in UTC, not the site zone.
        const zone = master.dtstart.utc ? 'UTC' : resolveTimeZone(master.dtstart.tzid, window.timeZone);
        const dtstart = zonedFrom(master.dtstart, zone);
        let starts: Temporal.ZonedDateTime[] = [];
        if (master.rrule) {
            const rule = parseRule(master.rrule);
            if (!rule) {
                // A rule that ended before the window cannot produce trips, supported or not.
                if (!ruleEndedBefore(master.rrule, window.start, zone)) stats.unsupportedRecurrence += 1;
                continue;
            }
            const result = ruleStarts(rule, dtstart, window, zone, master.dtstart.local.toPlainTime());
            if (result.capped) stats.capped = true;
            starts = result.starts;
        } else if (inWindow(dtstart, window)) {
            starts = [dtstart];
        }
        const replacements = resolveOverrides(overrides, zone);
        starts = applyExceptions(master, starts, replacements, zone, window);

        const duration = eventDuration(master, dtstart, zone);
        for (const start of starts.sort(Temporal.ZonedDateTime.compare)) {
            const local = start.withTimeZone(window.timeZone);
            if (!push({ event: master, start: local, end: local.add(duration), recurrenceKey: start.toInstant().toString() })) {
                return { instances, stats };
            }
        }
        for (const { event, original } of replacements) {
            if (!emitSingle(event, original)) return { instances, stats };
        }
    }

    // Overrides whose master is missing from the feed stand alone.
    for (const orphans of overridesByUid.values()) {
        for (const { event, original } of resolveOverrides(orphans, window.timeZone)) {
            if (!emitSingle(event, original)) return { instances, stats };
        }
    }

    instances.sort((a, b) => Temporal.ZonedDateTime.compare(a.start, b.start));
    return { instances, stats };
}
