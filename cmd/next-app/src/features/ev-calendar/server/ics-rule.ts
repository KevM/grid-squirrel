import { Temporal } from '@js-temporal/polyfill';
import { parseDateValue, type IcsDateValue } from './ics-time';

type Frequency = 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
const WEEKDAYS: Readonly<Record<string, number>> = { MO: 1, TU: 2, WE: 3, TH: 4, FR: 5, SA: 6, SU: 7 };
const SUPPORTED_PARTS = new Set(['FREQ', 'INTERVAL', 'COUNT', 'UNTIL', 'BYDAY', 'BYMONTHDAY', 'BYMONTH', 'BYSETPOS', 'WKST']);

interface ByDay {
    weekday: number;
    /** Nth occurrence in the month (negative from the end); null for every such weekday. */
    ordinal: number | null;
}

export interface Rule {
    freq: Frequency;
    interval: number;
    count: number | null;
    until: IcsDateValue | null;
    byDay: ByDay[];
    byMonthDay: number[];
    byMonth: number[];
    /** 1-based positions (negative from the end) picked from each period's dates; empty = all. */
    bySetPos: number[];
    weekStart: number;
}

function parseIntList(value: string, min: number, max: number): number[] | null {
    const out: number[] = [];
    for (const part of value.split(',')) {
        const parsed = Number(part);
        if (!Number.isInteger(parsed) || parsed === 0 || Math.abs(parsed) > max || parsed < -max || (parsed > 0 && parsed < min)) return null;
        out.push(parsed);
    }
    return out;
}

/** Parses an RRULE, or returns null when it uses parts this expander does not implement. */
export function parseRule(raw: string): Rule | null {
    const parts = new Map<string, string>();
    for (const piece of raw.split(';')) {
        const eq = piece.indexOf('=');
        if (eq <= 0) continue;
        parts.set(piece.slice(0, eq).trim().toUpperCase(), piece.slice(eq + 1).trim().toUpperCase());
    }
    for (const key of parts.keys()) if (!SUPPORTED_PARTS.has(key)) return null;
    const freq = parts.get('FREQ');
    if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null;

    const interval = parts.has('INTERVAL') ? Number(parts.get('INTERVAL')) : 1;
    if (!Number.isInteger(interval) || interval < 1 || interval > 1000) return null;
    const count = parts.has('COUNT') ? Number(parts.get('COUNT')) : null;
    if (count !== null && (!Number.isInteger(count) || count < 1)) return null;
    let until: IcsDateValue | null = null;
    if (parts.has('UNTIL')) {
        // UNTIL never carries a TZID; a non-Z time is floating in the event's zone.
        const raw = parts.get('UNTIL')!;
        until = parseDateValue(raw, {});
        if (!until) return null;
    }

    const byDay: ByDay[] = [];
    if (parts.has('BYDAY')) {
        for (const token of parts.get('BYDAY')!.split(',')) {
            const match = /^([+-]?\d{1,2})?(MO|TU|WE|TH|FR|SA|SU)$/.exec(token.trim());
            if (!match) return null;
            const ordinal = match[1] ? Number(match[1]) : null;
            if (ordinal !== null && (ordinal === 0 || Math.abs(ordinal) > 5)) return null;
            byDay.push({ weekday: WEEKDAYS[match[2]], ordinal });
        }
    }
    const byMonthDay = parts.has('BYMONTHDAY') ? parseIntList(parts.get('BYMONTHDAY')!, 1, 31) : [];
    const byMonth = parts.has('BYMONTH') ? parseIntList(parts.get('BYMONTH')!, 1, 12) : [];
    // Outlook writes "first Tuesday" as BYDAY=TU;BYSETPOS=1 rather than BYDAY=1TU.
    const bySetPos = parts.has('BYSETPOS') ? parseIntList(parts.get('BYSETPOS')!, 1, 366) : [];
    if (!byMonthDay || !byMonth || !bySetPos || byMonth.some(m => m < 0)) return null;
    const weekStart = WEEKDAYS[parts.get('WKST') ?? 'MO'];
    if (!weekStart) return null;

    // Combinations RFC 5545 forbids, or that only make sense with BYYEARDAY.
    const hasOrdinal = byDay.some(d => d.ordinal !== null);
    if (hasOrdinal && (freq === 'DAILY' || freq === 'WEEKLY')) return null;
    if (hasOrdinal && freq === 'YEARLY' && byMonth.length === 0) return null;
    if (byMonthDay.length > 0 && freq === 'WEEKLY') return null;

    return { freq, interval, count, until, byDay, byMonthDay, byMonth, bySetPos, weekStart };
}

/** Whether a rule's UNTIL (read even when the rest of the rule is unsupported) is before `start`. */
export function ruleEndedBefore(raw: string, start: Temporal.Instant, zone: string): boolean {
    const value = /(?:^|;)\s*UNTIL=([^;]+)/i.exec(raw)?.[1].trim().toUpperCase();
    if (!value) return false;
    const until = parseDateValue(value, {});
    if (!until) return false;
    if (until.kind === 'date') return Temporal.PlainDate.compare(until.date, start.toZonedDateTimeISO(zone).toPlainDate()) < 0;
    const end = until.utc ? until.local.toZonedDateTime('UTC') : until.local.toZonedDateTime(zone, { disambiguation: 'compatible' });
    return Temporal.Instant.compare(end.toInstant(), start) < 0;
}
