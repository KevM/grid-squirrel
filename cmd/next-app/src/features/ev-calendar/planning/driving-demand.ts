import { groupDrivingBlocks, sharedDepartureMs, tripAwayEndSec, tripAwayStartSec } from './trip-timing';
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
            const departure = sharedDepartureMs(trip, nowMs);
            if (departure === null) {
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
                const startsChain = owned && visible[++nextVisible]?.chainedFromPrevious;
                const sharedAt = sharedDepartureMs(trip, nowMs) ?? nowMs;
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

        const visible = visibleByDate.get(date) ?? [];
        const visibleWallKwh = visible.reduce((sum, trip) => sum + effectiveTripWallKwh(trip), baselineWallKwh);
        coverage.push({ date, totalBatteryKwh: (visibleWallKwh + (offset === 0 ? reservedWallKwh : 0)) * params.chargingEfficiency });
        dailyTotals.push({
            date,
            totalWallKwh: roundOne(visibleWallKwh),
            tripCount: visible.length,
        });

        // Build only the blocks the scheduler will use. Baseline-only days keep
        // the morning deadline. After a trip, baseline driving can wait until day end.
        const blocks = groupDrivingBlocks(dayTrips);
        const separateBaseline = blocks.length > 0 && baselineBatteryKwh > 0 && dayEndSec > nowSec;
        if (!blocks.length || separateBaseline) blocks.push([]);
        for (const [index, block] of blocks.entries()) {
            const last = index === blocks.length - 1;
            const wallKwh = block.reduce((sum, trip) => sum + effectiveTripWallKwh(trip), 0);
            const consumptionEvents = block.map(trip => ({
                atSec: tripAwayEndSec(trip),
                batteryKwh: effectiveTripWallKwh(trip) * params.chargingEfficiency,
            }));
            if (last && baselineBatteryKwh > 0) {
                consumptionEvents.push({ atSec: dayEndSec, batteryKwh: baselineBatteryKwh });
            }
            consumptionEvents.sort((a, b) => a.atSec - b.atSec);
            const morning = dayStartSec + 8 * 3600;
            const nextTrip = block.find(trip => tripAwayStartSec(trip) > nowSec);
            const firstDepartureSec = block.length
                ? (nextTrip ? tripAwayStartSec(nextTrip) : nowSec)
                : (separateBaseline || morning <= nowSec ? Math.max(nowSec, dayEndSec) : morning);
            planningDemands.push({
                date, dayStartSec, dayEndSec, firstDepartureSec, consumptionEvents,
                tripCount: block.length,
                totalBatteryKwh: wallKwh * params.chargingEfficiency + (last ? baselineBatteryKwh : 0),
                totalWallKwh: wallKwh + (last ? baselineWallKwh : 0),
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
