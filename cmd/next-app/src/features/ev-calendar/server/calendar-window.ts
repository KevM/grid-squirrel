import { Temporal } from '@js-temporal/polyfill';

export const FORECAST_DAYS_BEFORE = 1;
export const FORECAST_DAYS_AFTER = 10;

export interface CalendarWindow {
    /** Inclusive. */
    start: Temporal.Instant;
    /** Exclusive. */
    end: Temporal.Instant;
    timeZone: string;
}

/** `[start of (today - 1 day), start of (today + 11 days))` in the site's zone: yesterday through today + 10. */
export function forecastWindow(now: Temporal.Instant, timeZone: string): CalendarWindow {
    const today = now.toZonedDateTimeISO(timeZone).toPlainDate();
    return {
        start: today.subtract({ days: FORECAST_DAYS_BEFORE }).toZonedDateTime({ timeZone }).toInstant(),
        end: today.add({ days: FORECAST_DAYS_AFTER + 1 }).toZonedDateTime({ timeZone }).toInstant(),
        timeZone,
    };
}

export function inWindow(start: Temporal.ZonedDateTime, window: CalendarWindow): boolean {
    const instant = start.toInstant();
    return Temporal.Instant.compare(instant, window.start) >= 0 && Temporal.Instant.compare(instant, window.end) < 0;
}
