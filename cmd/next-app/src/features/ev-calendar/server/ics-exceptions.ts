import type { Temporal } from '@js-temporal/polyfill';
import type { IcsEvent } from './ics-parse';
import { resolveTimeZone, zonedFrom } from './ics-time';
import { inWindow, type CalendarWindow } from './calendar-window';

// An edited event keeps its original instant as its key, even when moved across zones.
export function resolveOverrides(overrides: readonly IcsEvent[], zone: string) {
    return overrides.map(event => {
        const id = event.recurrenceId;
        const original = id?.kind === 'datetime' ? zonedFrom(id, resolveTimeZone(id.tzid, zone)) : null;
        return { event, original };
    });
}

export function applyExceptions(
    master: IcsEvent,
    starts: Temporal.ZonedDateTime[],
    overrides: ReturnType<typeof resolveOverrides>,
    zone: string,
    window: CalendarWindow,
): Temporal.ZonedDateTime[] {
    if (master.rdates.length) {
        const seen = new Set(starts.map(start => start.epochNanoseconds));
        for (const value of master.rdates) {
            if (value.kind !== 'datetime') continue;
            const extra = zonedFrom(value, resolveTimeZone(value.tzid, zone)).withTimeZone(zone);
            if (!inWindow(extra, window) || seen.has(extra.epochNanoseconds)) continue;
            seen.add(extra.epochNanoseconds);
            starts.push(extra);
        }
    }
    if (!starts.length || (!master.exdates.length && !overrides.length)) return starts;

    // Date exclusions use the series calendar. Timed exclusions match across zones.
    const dates = new Set<string>();
    const instants = new Set<bigint>();
    for (const value of master.exdates) {
        if (value.kind === 'date') dates.add(value.date.toString());
        else instants.add(zonedFrom(value, resolveTimeZone(value.tzid, zone)).epochNanoseconds);
    }
    for (const { event, original } of overrides) {
        if (original) instants.add(original.epochNanoseconds);
        else if (event.recurrenceId?.kind === 'date') dates.add(event.recurrenceId.date.toString());
    }
    return starts.filter(start => !instants.has(start.epochNanoseconds)
        && (!dates.size || !dates.has(start.toPlainDate().toString())));
}
