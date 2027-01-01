import { Temporal } from '@js-temporal/polyfill';
import { getSiteLocalDate } from '@/lib/date-utils';

import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/billing-anchor-rules.generated.json';

const rules = embeddedRules<{
    monthOffset(anchor: number, today: number, daysInMonth: number): number;
    anchorDay(anchor: number, daysInMonth: number): number;
}>(artifact);

function cycleBoundary(billingDay: number, instant: Date, timeZone: string, following: boolean): Date {
    const local = Temporal.Instant.from(instant.toISOString()).toZonedDateTimeISO(timeZone).toPlainDate();
    // Validate before conversion to a WASM integer, which would truncate fractional values.
    const anchor = parseBillingDay(billingDay) ?? 1;
    const months = following ? 1 : rules.monthOffset(anchor, local.day, local.daysInMonth);
    const month = local.with({ day: 1 }).add({ months });
    return getSiteLocalDate(month.year, month.month, rules.anchorDay(anchor, month.daysInMonth), timeZone);
}

/** Site-local start of the cycle containing now, clamped for short months. */
export function getCurrentCycleStart(billingStartDay: number, now: Date, timeZone: string): Date {
    return cycleBoundary(billingStartDay, now, timeZone, false);
}

/** Reapply the configured day to the following month, even after a short February. */
export function getNextCycleStart(billingStartDay: number, cycleStart: Date, timeZone: string): Date {
    return cycleBoundary(billingStartDay, cycleStart, timeZone, true);
}

/**
 * Parses a user-supplied billing day. Accepts an integer 1–31 given as a number
 * or a string of digits; anything else is null. Short months clamp the day at
 * use (see getCurrentCycleStart), so 29–31 are valid.
 */
export function parseBillingDay(value: unknown): number | null {
    const day = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (typeof day !== 'number' || !Number.isInteger(day) || day < 1 || day > 31) return null;
    return day;
}
