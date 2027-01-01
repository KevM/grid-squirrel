import { Temporal } from '@js-temporal/polyfill';

export const CHART_FONT_FAMILY = '"TRMNL12", "TRMNL16", "TRMNL21", "NicoPups", "Inter Variable", Inter, sans-serif';

export interface HourLabelEntry {
    x: number;
    label: string;
    anchor: 'middle' | 'start';
}

export interface HourTick {
    /** UTC instant (epoch ms) of the site-local h:00 tick. */
    epochMs: number;
    /** Display label, e.g. "12am" | "6am" | "12pm" | "6pm". */
    label: string;
}

function hourLabel(h: number): string {
    const amPm = h % 24 < 12 ? 'am' : 'pm';
    let displayH = h % 12;
    if (displayH === 0) displayH = 12;
    return `${displayH}${amPm}`;
}

/**
 * Returns the 12am/6am/12pm/6pm/next-12am tick instants for the site-local day
 * containing `startTime`, filtered to [startTime, endTime] and computed in
 * `timeZone`. Uses @js-temporal/polyfill (same idiom as billing-cycle.ts) so
 * ticks land correctly even across DST transitions. Defaults to 'UTC'.
 */
export function buildHourTicks(
    startTime: number,
    endTime: number,
    timeZone: string = 'UTC'
): HourTick[] {
    const tz = timeZone || 'UTC';
    const localDate = Temporal.Instant
        .fromEpochMilliseconds(startTime)
        .toZonedDateTimeISO(tz)
        .toPlainDate();

    const ticks: HourTick[] = [];
    for (let h = 0; h <= 24; h += 6) {
        const zoned = localDate
            .add({ days: Math.floor(h / 24) })
            .toZonedDateTime({
                timeZone: tz,
                plainTime: Temporal.PlainTime.from({ hour: h % 24 })
            });
        const epochMs = zoned.epochMilliseconds;
        if (epochMs >= startTime && epochMs <= endTime) {
            ticks.push({ epochMs, label: hourLabel(h) });
        }
    }
    return ticks;
}

export function buildHourLabelEntries(
    startTime: number,
    endTime: number,
    getX: (ts: number) => number,
    leftInset = 0,
    timeZone = 'UTC'
): HourLabelEntry[] {
    const entries: HourLabelEntry[] = buildHourTicks(startTime, endTime, timeZone)
        .map((tick) => ({
            x: getX(tick.epochMs),
            label: tick.label,
            anchor: 'middle' as const
        }));

    const hasMidnightLabel = entries.some((entry) => entry.label === '12am');
    if (!hasMidnightLabel && entries.length <= 2) {
        const midnightX = leftInset + 2;
        const minLabelSpacingPx = 28;
        return [
            { x: midnightX, label: '12am', anchor: 'start' },
            ...entries.filter((entry) => (entry.x - midnightX) >= minLabelSpacingPx)
        ];
    }

    return entries;
}
