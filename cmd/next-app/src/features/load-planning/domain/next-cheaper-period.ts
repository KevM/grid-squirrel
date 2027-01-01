import type { Schedule, TariffPeriod } from '@/lib/schedule';
import type { TariffSchedule } from '@/lib/db-types';
import type { UsageData } from '@/lib/energy-repo';
import { computeMarginalCost, type MarginalCostResult } from '@/lib/marginal-cost';

export interface CheaperPeriod {
    name: string;
    startsAt: Date;
    marginalCost: number;
    basis: 'sell' | 'buy';
}

/** Build the lookup key used to match a cycle UsageData entry to a schedule period. */
export function periodKey(name: string): string {
    return name;
}

export function buildMarginalByKey(cycle: UsageData[]): Map<string, MarginalCostResult> {
    const map = new Map<string, MarginalCostResult>();
    for (const u of cycle) {
        const name = u.touName ?? 'Unknown';
        const key = periodKey(name);
        map.set(key, computeMarginalCost(u));
    }
    return map;
}

const HOUR_MS = 60 * 60 * 1000;

/**
 * Snap a UTC instant back to the start of its enclosing wall-clock hour in
 * `timeZone`. These labels retain the hourly sampling used by load timing.
 * The mobile timeline resolves exact minute boundaries separately.
 */
function snapToLocalHourStart(cursor: Date, timeZone: string): Date {
    const parts: Record<string, string> = {};
    new Intl.DateTimeFormat('en-US', {
        timeZone, minute: '2-digit', second: '2-digit', hour12: false
    }).formatToParts(cursor).forEach((p) => { parts[p.type] = p.value; });
    const minute = parseInt(parts.minute, 10) || 0;
    const second = parseInt(parts.second, 10) || 0;
    const msIntoHour = minute * 60_000 + second * 1000 + cursor.getMilliseconds();
    return new Date(cursor.getTime() - msIntoHour);
}

interface ScheduleTransition {
    elapsed: number;
    /** Local-hour-aligned start of the new period in the site timezone. */
    start: Date;
    schedule: TariffSchedule;
    period: TariffPeriod;
}

/**
 * Yield each schedule transition occurring strictly after `now`, walking
 * wall-clock hours up to the horizon. We don't trust `tp.start` / `tp.end`
 * from Schedule.getTariffPeriod — it stamps both with the query time rather
 * than the period boundaries — so transitions are detected by comparing
 * `schedule.id` against the previous hour's match.
 *
 * The walk stops at a rate plan change. Callers key cycle balances by TOU
 * name, and the bill nets each plan separately, so a later plan's period must
 * never be matched to the active plan's balance — even when the names agree.
 */
function* walkScheduleTransitions(
    schedule: Schedule,
    now: Date,
    timeZone: string,
    maxHorizonHours: number,
    active: TariffPeriod,
): Generator<ScheduleTransition> {

    const planName = active.tariff.name || 'Unknown';
    let prevScheduleId = active.schedule.id;
    const horizonMs = maxHorizonHours * HOUR_MS;
    for (let elapsed = HOUR_MS; elapsed <= horizonMs; elapsed += HOUR_MS) {
        const cursor = new Date(now.getTime() + elapsed);
        const tp = schedule.getTariffPeriod(cursor);
        if (!tp) continue;
        if ((tp.tariff.name || 'Unknown') !== planName) return;
        if (tp.schedule.id === prevScheduleId) continue;
        yield {
            elapsed,
            start: snapToLocalHourStart(cursor, timeZone),
            schedule: tp.schedule,
            period: tp
        };
        prevScheduleId = tp.schedule.id;
    }
}

// The comparison uses observed balances only. Start labels also cover periods
// that have not occurred this cycle. Keep their search windows independent.
export function upcomingPeriods(
    schedule: Schedule,
    now: Date,
    timeZone: string,
    active: TariffPeriod | null,
    observed: ReadonlyMap<string, MarginalCostResult>,
    pricing: UsageData[],
) {
    const starts = new Map<string, Date>();
    let cheaper: CheaperPeriod | null = null;
    if (!active) return { cheaper, starts };

    const remaining = new Set(pricing.map(u => periodKey(u.touName ?? 'Unknown')));
    const activeCost = observed.get(periodKey(active.schedule.name ?? 'Unknown'))?.marginalCost;
    const compareHours = activeCost == null ? 0 : 48;
    const horizon = remaining.size ? 7 * 24 : compareHours;
    for (const t of walkScheduleTransitions(schedule, now, timeZone, horizon, active)) {
        const name = t.schedule.name ?? 'Unknown';
        const key = periodKey(name);
        if (remaining.delete(key)) starts.set(key, t.start);

        // Compare the sampled hour, not the rounded display time.
        if (!cheaper && activeCost != null && t.elapsed <= compareHours * HOUR_MS) {
            const marginal = observed.get(key);
            if (marginal && marginal.marginalCost !== null) {
                const basis = marginal.basis === 'sell' ? 'sell' : 'buy';
                const cost = basis === 'sell'
                    ? t.schedule.sell_rate ?? t.period.season.sell_rate
                    : t.schedule.buy_rate ?? t.period.season.buy_rate;
                if (cost < activeCost) cheaper = { name, startsAt: t.start, marginalCost: cost, basis };
            }
        }
        if (!remaining.size && (cheaper || t.elapsed >= compareHours * HOUR_MS)) break;
    }
    return { cheaper, starts };
}

/**
 * Format a future Date as a human-friendly relative phrase in the site's
 * timezone. Examples (en-US):
 *   "today at 8 PM"
 *   "tomorrow at 6 AM"
 *   "Friday at 8 AM"  (within a week)
 *   "Mar 25 at 8 AM"  (further out)
 */
export function formatRelativeStart(start: Date, now: Date, timeZone: string): string {
    const dayKey = (d: Date) =>
        new Intl.DateTimeFormat('en-US', {
            timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
        }).format(d);

    const startKey = dayKey(start);
    const nowKey = dayKey(now);

    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const tomorrowKey = dayKey(tomorrow);

    const time = new Intl.DateTimeFormat('en-US', {
        timeZone, hour: 'numeric', minute: '2-digit', hour12: true
    }).format(start)
        .replace(':00', ''); // "8 PM" instead of "8:00 PM"

    if (startKey === nowKey) return `today at ${time}`;
    if (startKey === tomorrowKey) return `tomorrow at ${time}`;

    const daysOut = Math.round((start.getTime() - now.getTime()) / (24 * 60 * 60 * 1000));
    if (daysOut < 7) {
        const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'long' }).format(start);
        return `${weekday} at ${time}`;
    }

    const date = new Intl.DateTimeFormat('en-US', {
        timeZone, month: 'short', day: 'numeric'
    }).format(start);
    return `${date} at ${time}`;
}
