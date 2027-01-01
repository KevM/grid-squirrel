import type { TripForecast } from '../contracts/calendar';

// AAA combined MPGe with cabin conditioning at 20°F and 95°F relative to
// 75°F. Interpolate to a mild plateau and cap losses at the tested extremes.
export function drivingEfficiencyFactor(celsius?: number): number {
    if (celsius === undefined || !Number.isFinite(celsius) || celsius < -90 || celsius > 60) return 1;
    const fahrenheit = celsius * 1.8 + 32;
    if (fahrenheit < 60) return 1 - .39 * Math.min(1, (60 - fahrenheit) / 40);
    if (fahrenheit > 75) return 1 - .17 * Math.min(1, (fahrenheit - 75) / 20);
    return 1;
}

export type DrivingAdjustments = Readonly<Record<number, { outbound: number; returning: number }>>;

/** Only affected trips enter the timeline revision. Match UTC instants across DST transitions. */
export function drivingAdjustments(trips: readonly TripForecast[], hourlyCelsius?: Record<number, number>) {
    if (!hourlyCelsius) return;
    const factor = (at: string) => drivingEfficiencyFactor(hourlyCelsius[Math.floor(Date.parse(at) / 3600000) * 3600]);
    const adjustments: Record<number, DrivingAdjustments[number]> = {};
    for (const trip of trips) {
        if (trip.excluded || trip.skipReason || trip.homeChanged) continue;
        // Chained stops share the first departure. Event start is the closest
        // independent timestamp stored for a subsequent inter-stop drive.
        const outbound = factor(trip.chainedFromPrevious ? trip.startAt : trip.departAt ?? trip.startAt);
        const returning = trip.returnWallKwh === 0 ? 1 : factor(trip.endAt);
        if (outbound < 1 || returning < 1) adjustments[trip.id] = { outbound, returning };
    }
    return Object.keys(adjustments).length ? adjustments : undefined;
}

export function tripEnergy(trip: TripForecast, wallKwh: number, returnOnly: boolean, adjustments?: DrivingAdjustments) {
    const returning = Math.min(wallKwh, Math.max(0, trip.returnWallKwh ?? wallKwh / 2));
    const baseline = returnOnly ? returning : wallKwh;
    const factors = adjustments?.[trip.id];
    const extra = factors
        ? (baseline - returning) * (1 / factors.outbound - 1) + returning * (1 / factors.returning - 1)
        : 0;
    return { wallKwh: baseline + extra, extra, material: extra > 0 && extra >= baseline * .05 };
}
