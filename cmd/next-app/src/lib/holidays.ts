/**
 * Data-driven utility-holiday calendar for TOU schedule resolution.
 *
 * Utilities bill designated holidays at weekend/off-peak rates. When a fixed
 * holiday falls on a weekend it is *observed* on the adjacent weekday
 * (Saturday -> preceding Friday, Sunday -> following Monday), and that
 * observed day gets holiday rates. Holidays are data, not code, so a
 * per-utility calendar can be swapped in later via the `rules` parameter.
 */

export type HolidayRule =
    | {
        kind: 'fixed';
        month: number; // 1-12
        day: number;   // 1-31
        /** Shift observance to Friday/Monday when the date falls on Sat/Sun. */
        shiftWeekendObservance: boolean;
    }
    | {
        kind: 'nth-weekday';
        month: number;   // 1-12
        weekday: number; // 0=Sun ... 6=Sat (JS Date convention)
        nth: number;     // 1-4, or -1 for the last occurrence in the month
    };

/** The standard six US utility TOU holidays (e.g. We Energies). */
export const US_TOU_HOLIDAYS: HolidayRule[] = [
    { kind: 'fixed', month: 1, day: 1, shiftWeekendObservance: true },    // New Year's Day
    { kind: 'nth-weekday', month: 5, weekday: 1, nth: -1 },               // Memorial Day
    { kind: 'fixed', month: 7, day: 4, shiftWeekendObservance: true },    // Independence Day
    { kind: 'nth-weekday', month: 9, weekday: 1, nth: 1 },                // Labor Day
    { kind: 'nth-weekday', month: 11, weekday: 4, nth: 4 },               // Thanksgiving
    { kind: 'fixed', month: 12, day: 25, shiftWeekendObservance: true },  // Christmas
];

function holidayDate(year: number, rule: HolidayRule): Date | null {
    const month = rule.month - 1;
    if (rule.kind === 'fixed') {
        const date = new Date(Date.UTC(year, month, rule.day));
        // February 29 is absent in ordinary years.
        return date.getUTCMonth() === month ? date : null;
    }
    const last = rule.nth === -1;
    const date = new Date(Date.UTC(year, last ? month + 1 : month, last ? 0 : 1));
    const weekday = date.getUTCDay();
    const offset = last
        ? -((weekday - rule.weekday + 7) % 7)
        : (rule.weekday - weekday + 7) % 7 + 7 * (rule.nth - 1);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.getUTCMonth() === month ? date : null;
}

/** Sorted, distinct local calendar dates, including both actual and observed holidays. */
export function observedHolidayDates(year: number, rules: readonly HolidayRule[] = US_TOU_HOLIDAYS): string[] {
    const dates = new Set<string>();
    function add(date: Date) {
        if (date.getUTCFullYear() === year) dates.add(date.toISOString().slice(0, 10));
    }
    for (const rule of rules) {
        // Only a weekend at a year boundary can contribute from an adjacent year.
        const years = rule.kind === 'fixed' && rule.shiftWeekendObservance
            ? [year - 1, year, year + 1] : [year];
        for (const sourceYear of years) {
            const date = holidayDate(sourceYear, rule);
            if (!date) continue;
            add(date);
            if (rule.kind !== 'fixed' || !rule.shiftWeekendObservance) continue;
            const weekday = date.getUTCDay();
            if (weekday !== 0 && weekday !== 6) continue;
            date.setUTCDate(date.getUTCDate() + (weekday === 6 ? -1 : 1));
            add(date);
        }
    }
    return [...dates].sort();
}

/** For one-off checks. Schedule reuses a set of these dates throughout a year. */
export function isObservedHoliday(
    year: number, month: number, day: number, rules: readonly HolidayRule[] = US_TOU_HOLIDAYS
): boolean {
    const key = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    return observedHolidayDates(year, rules).includes(key);
}
