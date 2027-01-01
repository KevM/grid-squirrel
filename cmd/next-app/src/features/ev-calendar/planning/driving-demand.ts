import { Temporal } from '@js-temporal/polyfill';
import { drivingWallKwh } from '@/features/load-planning/domain/driving-settings';
import type { DailyDrivingTotalDTO } from '../contracts/forecast';
import type { TripForecast } from '../contracts/calendar';
import type { TimelineTrace } from './timeline-projection';
import { tripEnergy, type DrivingAdjustments } from './driving-temperature';
import { projectBattery } from './charge-window-rules';
import { FORECAST_HORIZON_DAYS, roundOne } from './planning-units';

const DAY_MS = 86_400_000;

export interface ConsumptionEvent {
    atSec: number;
    batteryKwh: number;
}

export interface DayDemand {
    date: string;
    dayStartSec: number;
    dayEndSec: number;
    tripCount: number;
    totalBatteryKwh: number;
    totalWallKwh: number;
    firstDepartureSec: number;
    consumptionEvents: ConsumptionEvent[];
}

/** Travel-adjusted departure time (seconds); falls back to event start when `departAt` is absent. */
export function tripAwayStartSec(trip: TripForecast): number {
    const startSec = Math.floor(Date.parse(trip.startAt) / 1000);
    if (!trip.departAt) return startSec;
    const departSec = Math.floor(Date.parse(trip.departAt) / 1000);
    return Number.isFinite(departSec) ? Math.min(departSec, startSec) : startSec;
}

/** Travel-adjusted home return time (seconds); falls back to event end when `returnAt` is absent. */
export function tripAwayEndSec(trip: TripForecast): number {
    const endSec = Math.floor(Date.parse(trip.endAt) / 1000);
    if (!trip.returnAt) return endSec;
    const returnSec = Math.floor(Date.parse(trip.returnAt) / 1000);
    return Number.isFinite(returnSec) ? Math.max(returnSec, endSec) : endSec;
}

export function buildDailyDemands(params: {
    now: Temporal.Instant;
    timeZone: string;
    trips: readonly TripForecast[];
    visibleSubscriptionIds?: ReadonlySet<string>;
    vehicleJobId: string;
    efficiencyMiPerKwh: number;
    chargingEfficiency: number;
    dailyBaselineMiles: number;
    /** Confirmed non-drift anchor (`source !== 'estimated_drift'`) so mid-trip corrections exclude the outbound leg. */
    confirmedAnchorMs?: number;
    adjustments?: DrivingAdjustments;
    trace?: TimelineTrace;
}) {
    const nowZdt = params.now.toZonedDateTimeISO(params.timeZone);
    const today = nowZdt.toPlainDate();
    const todayStr = today.toString();
    const horizonEnd = today.add({ days: FORECAST_HORIZON_DAYS }).toString();
    const nowMs = params.now.epochMilliseconds;
    const nowSec = Math.floor(nowMs / 1000);
    const confirmedMs = params.confirmedAnchorMs ?? Number.NaN;
    const energy = new Map<TripForecast, ReturnType<typeof tripEnergy>>();
    const effectiveTripWallKwh = (trip: TripForecast): number => {
        const cached = energy.get(trip);
        if (cached) return cached.wallKwh;
        const wallKwh = trip.estimatedWallKwh ?? drivingWallKwh(trip.distanceMiles ?? 0, params);
        const eventStartMs = Date.parse(trip.startAt);
        const isMidTripCorrection =
            Number.isFinite(confirmedMs)
            && Number.isFinite(eventStartMs)
            && confirmedMs > eventStartMs
            && confirmedMs <= tripAwayEndSec(trip) * 1000;
        const adjusted = tripEnergy(trip, wallKwh, isMidTripCorrection, params.adjustments);
        energy.set(trip, adjusted);
        return adjusted.wallKwh;
    };

    // Separate the viewer's daily breakdown from household demand. Appointment
    // dates are private even when a shared departure is just before midnight.
    // Ongoing or undated shared demand still affects range, but has no public
    // calendar day. Reserve that energy immediately instead of exposing a date.
    let reservedWallKwh = 0;
    const visibleByDate = new Map<string, TripForecast[]>();
    const activeTripsByDate = new Map<string, TripForecast[]>();
    for (const trip of params.trips) {
        if (trip.vehicleJobId !== params.vehicleJobId) continue;
        if (trip.excluded || trip.skipReason !== null || (trip.estimatedWallKwh === null && trip.distanceMiles === null)) continue;
        if (tripAwayEndSec(trip) * 1000 <= nowMs) continue;
        // Carry unfinished trips that started before today onto today's forecast demand.
        const effectiveDate = trip.date < todayStr ? todayStr : trip.date;
        const list = activeTripsByDate.get(effectiveDate) ?? [];
        list.push(trip);
        activeTripsByDate.set(effectiveDate, list);

        let visibleDate = effectiveDate;
        if (!params.visibleSubscriptionIds?.has(trip.subscriptionId)) {
            const departure = Date.parse(trip.departAt ?? '');
            if (!(departure > nowMs && Date.parse(trip.endAt) > nowMs && trip.distanceMiles !== null)) {
                if (effectiveDate < horizonEnd) {
                    reservedWallKwh += effectiveTripWallKwh(trip);
                }
                continue;
            }
            visibleDate = Temporal.Instant.fromEpochMilliseconds(departure)
                .toZonedDateTimeISO(params.timeZone).toPlainDate().toString();
        }
        const visible = visibleByDate.get(visibleDate) ?? [];
        visible.push(trip);
        visibleByDate.set(visibleDate, visible);
    }

    const dailyTotals: DailyDrivingTotalDTO[] = [];
    const coverage: Pick<DayDemand, 'date' | 'totalBatteryKwh'>[] = [];
    const planningDemands: DayDemand[] = [];
    for (let offset = 0; offset < FORECAST_HORIZON_DAYS; offset += 1) {
        const plainDate = today.add({ days: offset });
        const date = plainDate.toString();
        const dayStartZdt = plainDate.toZonedDateTime({ timeZone: params.timeZone });
        const dayEndZdt = plainDate.add({ days: 1 }).toZonedDateTime({ timeZone: params.timeZone });
        const dayStartSec = Math.floor(dayStartZdt.epochMilliseconds / 1000);
        const dayEndSec = Math.floor(dayEndZdt.epochMilliseconds / 1000);

        const dayTrips = [...(activeTripsByDate.get(date) ?? [])].sort(
            (a, b) => tripAwayStartSec(a) - tripAwayStartSec(b) || tripAwayEndSec(a) - tripAwayEndSec(b),
        );
        // Trace once before block splitting. The planner still uses private
        // return times internally, but the viewer can see only shared departures.
        const trace = params.trace;
        if (trace) {
            const visible = dayTrips.filter(t => params.visibleSubscriptionIds?.has(t.subscriptionId));
            let nextVisible = 0;
            dayTrips.forEach(trip => {
                const owned = params.visibleSubscriptionIds?.has(trip.subscriptionId);
                const departure = Date.parse(trip.departAt ?? '');
                const startsChain = owned && visible[++nextVisible]?.chainedFromPrevious;
                const sharedAt = departure > nowMs && Date.parse(trip.endAt) > nowMs && trip.distanceMiles !== null
                    ? departure : nowMs;
                const batteryKwh = effectiveTripWallKwh(trip) * params.chargingEfficiency;
                trace.consumption.push({
                    tripId: owned ? trip.id : undefined,
                    start: owned ? tripAwayStartSec(trip) * 1000 : sharedAt,
                    end: owned ? tripAwayEndSec(trip) * 1000 : sharedAt,
                    endpoint: owned && trip.returnAt ? (startsChain ? 'stop' : 'home') : 'unknown',
                    batteryKwh,
                    temperatureAdjusted: owned && energy.get(trip)?.material ? true : undefined,
                });
            });
        }
        const tripWallKwh = dayTrips.reduce((sum, t) => sum + effectiveTripWallKwh(t), 0);
        const tripBatteryKwh = tripWallKwh * params.chargingEfficiency;

        const remainingDayFraction = offset === 0
            ? Math.max(0, (dayEndZdt.epochMilliseconds - nowMs) / DAY_MS)
            : 1;
        const baselineBatteryKwh = params.dailyBaselineMiles > 0
            ? (params.dailyBaselineMiles * remainingDayFraction) / params.efficiencyMiPerKwh
            : 0;
        const baselineWallKwh = baselineBatteryKwh / params.chargingEfficiency;
        if (baselineBatteryKwh > 0) {
            params.trace?.consumption.push({
                start: dayEndSec * 1000 - 1, end: dayEndSec * 1000 - 1, endpoint: 'unknown', batteryKwh: baselineBatteryKwh,
            });
        }

        let firstDepartureSec = dayStartSec + 8 * 3600;
        if (dayTrips.length > 0) {
            const futureStarts = dayTrips
                .map(t => tripAwayStartSec(t))
                .filter(startSec => startSec > nowSec);
            firstDepartureSec = futureStarts.length > 0 ? Math.min(...futureStarts) : nowSec;
        } else if (firstDepartureSec <= nowSec) {
            // Remaining baseline-only driving today is spread across the rest of the day, so keep
            // a future end-of-day deadline instead of collapsing the charging window to zero.
            firstDepartureSec = Math.max(nowSec, dayEndSec);
        }

        const consumptionEvents: ConsumptionEvent[] = dayTrips.map(t => ({
            atSec: tripAwayEndSec(t),
            batteryKwh: effectiveTripWallKwh(t) * params.chargingEfficiency,
        }));
        if (baselineBatteryKwh > 0) {
            consumptionEvents.push({ atSec: dayEndSec, batteryKwh: baselineBatteryKwh });
        }
        consumptionEvents.sort((a, b) => a.atSec - b.atSec);

        const fullDay: DayDemand = {
            date,
            dayStartSec,
            dayEndSec,
            tripCount: dayTrips.length,
            totalBatteryKwh: tripBatteryKwh + baselineBatteryKwh,
            totalWallKwh: tripWallKwh + baselineWallKwh,
            firstDepartureSec,
            consumptionEvents,
        };
        const visible = visibleByDate.get(date) ?? [];
        const visibleWallKwh = visible.reduce((sum, trip) => sum + effectiveTripWallKwh(trip), baselineWallKwh);
        coverage.push({ date, totalBatteryKwh: (visibleWallKwh + (offset === 0 ? reservedWallKwh : 0)) * params.chargingEfficiency });
        dailyTotals.push({
            date,
            totalWallKwh: roundOne(visibleWallKwh),
            tripCount: visible.length,
        });

        // Split a day with multiple unchained trip blocks separated by an at-home gap so a
        // same-day recharge between trips can satisfy demand without tripping exceeds_capacity.
        const blocks: TripForecast[][] = [];
        for (const trip of dayTrips) {
            const currentBlock = blocks[blocks.length - 1];
            const prevTrip = currentBlock?.[currentBlock.length - 1];
            const prevEndSec = prevTrip ? tripAwayEndSec(prevTrip) : 0;
            const startSec = tripAwayStartSec(trip);
            if (currentBlock && (trip.chainedFromPrevious || startSec <= prevEndSec + 300)) {
                currentBlock.push(trip);
            } else {
                blocks.push([trip]);
            }
        }
        if (blocks.length === 0) {
            planningDemands.push(fullDay);
            continue;
        }
        const splitPostTripBaseline = baselineBatteryKwh > 0 && dayEndSec > nowSec;
        if (blocks.length === 1 && !splitPostTripBaseline) {
            planningDemands.push(fullDay);
            continue;
        }
        for (let b = 0; b < blocks.length; b += 1) {
            const block = blocks[b];
            const isLast = b === blocks.length - 1;
            const includeBaseline = isLast && !splitPostTripBaseline && baselineBatteryKwh > 0;
            const blockWallKwh = block.reduce((sum, t) => sum + effectiveTripWallKwh(t), 0);
            const blockBatteryKwh = blockWallKwh * params.chargingEfficiency;
            const blockFutureStarts = block
                .map(t => tripAwayStartSec(t))
                .filter(s => s > nowSec);
            const blockDepartureSec = blockFutureStarts.length > 0 ? Math.min(...blockFutureStarts) : nowSec;
            const blockEvents: ConsumptionEvent[] = block.map(t => ({
                atSec: tripAwayEndSec(t),
                batteryKwh: effectiveTripWallKwh(t) * params.chargingEfficiency,
            }));
            if (includeBaseline) {
                blockEvents.push({ atSec: dayEndSec, batteryKwh: baselineBatteryKwh });
            }
            blockEvents.sort((a, bEv) => a.atSec - bEv.atSec);
            planningDemands.push({
                date,
                dayStartSec,
                dayEndSec,
                tripCount: block.length,
                totalBatteryKwh: blockBatteryKwh + (includeBaseline ? baselineBatteryKwh : 0),
                totalWallKwh: blockWallKwh + (includeBaseline ? baselineWallKwh : 0),
                firstDepartureSec: blockDepartureSec,
                consumptionEvents: blockEvents,
            });
        }
        if (splitPostTripBaseline) {
            planningDemands.push({
                date,
                dayStartSec,
                dayEndSec,
                tripCount: 0,
                totalBatteryKwh: baselineBatteryKwh,
                totalWallKwh: baselineWallKwh,
                firstDepartureSec: dayEndSec,
                consumptionEvents: [{ atSec: dayEndSec, batteryKwh: baselineBatteryKwh }],
            });
        }
    }
    // A resync can replace trip IDs without changing the driving plan.
    const temperatureExtras: [number, number][] = [];
    let temperatureAdjusted = false;
    for (const [trip, { extra, material }] of energy) {
        if (material && params.visibleSubscriptionIds?.has(trip.subscriptionId)) temperatureAdjusted = true;
        if (extra > 0) temperatureExtras.push([tripAwayEndSec(trip), extra]);
    }
    temperatureExtras.sort(([a, x], [b, y]) => a - b || x - y);
    return { coverage, planningDemands, dailyTotals, temperatureExtras, temperatureAdjusted };
}

export function findFirstDeadline(
    demands: readonly Pick<DayDemand, 'totalBatteryKwh'>[],
    startIndex: number,
    startingBatteryKwh: number,
    floorKwh: number,
): number | null {
    let running = startingBatteryKwh;
    for (let i = startIndex; i < demands.length; i += 1) {
        running -= demands[i].totalBatteryKwh;
        if (running < floorKwh - 1e-6) {
            return i;
        }
    }
    return null;
}

export function collectConsumptionEvents(demands: readonly DayDemand[]): ConsumptionEvent[] {
    return demands
        .flatMap(day => day.consumptionEvents)
        .sort((a, b) => a.atSec - b.atSec);
}

export function batteryAtTime(
    events: readonly ConsumptionEvent[],
    initialBatteryKwh: number,
    atSec: number,
): number {
    return projectBattery(events, initialBatteryKwh, atSec);
}

/**
 * Earliest timestamp `>= earliestSec` when enough intervening driving has occurred that adding
 * `addBatteryKwh` fits within `headroomCeilingKwh` (never exceeding battery capacity).
 */
export function earliestStartWithHeadroomSec(
    events: readonly ConsumptionEvent[],
    earliestSec: number,
    batteryAfterCharge1Kwh: number,
    addBatteryKwh: number,
    headroomCeilingKwh: number,
): number {
    return projectBattery(events, batteryAfterCharge1Kwh, earliestSec,
        addBatteryKwh, headroomCeilingKwh);
}
