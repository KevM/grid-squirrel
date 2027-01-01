import { Temporal } from '@js-temporal/polyfill';
import { MAX_FILL_DAYS } from './day-ranges';

/**
 * Days per response. Without `changedSince` a page is a calendar window of this many days. With it a page is
 * this many stored rows: the read asks for one more, which reveals whether a next page exists.
 */
export const PAGE_DAYS = 92;
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/;

/** A real calendar date written as `YYYY-MM-DD`, or null. */
function parseDay(value: string): Temporal.PlainDate | null {
    if (!DAY_PATTERN.test(value)) return null;
    try {
        const day = Temporal.PlainDate.from(value);
        return day.toString() === value ? day : null;
    } catch {
        return null;
    }
}

function parseInstant(value: string): Date | null {
    if (!INSTANT_PATTERN.test(value)) return null;
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : new Date(ms);
}

/** Read a fill body: `{ from: 'YYYY-MM-DD', days: 1...92, periodStart?, periodEnd? }`, or null. */
export function parseFill(body: unknown): { from: Temporal.PlainDate; days: number; period: { start: Date; end: Date } | null } | null {
    if (!body || typeof body !== 'object') return null;
    const { from, days, periodStart, periodEnd } = body as Record<string, unknown>;
    if (typeof from !== 'string') return null;
    if (typeof days !== 'number' || !Number.isInteger(days) || days < 1 || days > MAX_FILL_DAYS) return null;
    const day = parseDay(from);
    if (!day) return null;
    const ps = typeof periodStart === 'string' ? parseInstant(periodStart) : null;
    const pe = typeof periodEnd === 'string' ? parseInstant(periodEnd) : null;
    const period = ps && pe && ps < pe ? { start: ps, end: pe } : null;
    return { from: day, days, period };
}

export type FillRequest = NonNullable<ReturnType<typeof parseFill>>;

export function planDayPage(search: URLSearchParams, today: Temporal.PlainDate) {
    const fromParam = search.get('from');
    const toParam = search.get('to');
    if (fromParam === null && toParam !== null) return { kind: 'invalid', error: 'to needs from' } as const;
    const from = fromParam === null ? today : parseDay(fromParam);
    if (!from) return { kind: 'invalid', error: 'Invalid from' } as const;
    const to = toParam === null ? null : parseDay(toParam);
    if (toParam !== null && !to) return { kind: 'invalid', error: 'Invalid to' } as const;
    if (to && Temporal.PlainDate.compare(to, from) < 0) return { kind: 'invalid', error: 'to is before from' } as const;
    const changedSinceParam = search.get('changedSince');
    const changedSince = changedSinceParam === null ? null : parseInstant(changedSinceParam);
    if (changedSinceParam !== null && !changedSince) return { kind: 'invalid', error: 'Invalid changedSince' } as const;

    if (Temporal.PlainDate.compare(from, today) > 0) return { kind: 'future' } as const;
    const through = to && Temporal.PlainDate.compare(to, today) < 0 ? to : today;
    if (changedSince) return { kind: 'changes', from, through, changedSince } as const;
    const last = from.add({ days: PAGE_DAYS - 1 });
    const more = Temporal.PlainDate.compare(last, through) < 0;
    return {
        kind: 'calendar', from, through: more ? last : through,
        nextFrom: more ? last.add({ days: 1 }).toString() : null,
    } as const;
}
