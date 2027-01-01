import type { ResolvedCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import type { TripSkipReason } from '../contracts/calendar';
import type { VehicleSocSnapshot } from '../contracts/vehicle';
import { baselineBatteryKwh } from './vehicle-soc';
import { tripKey } from './trip-key';

export interface VehiclePruneCar {
    jobId: string;
    capacityKwh: number;
    initialStateOfCharge: number;
    driving: ResolvedCarDrivingSettings;
    /** Car creation/update ISO timestamp, bounding baseline drift so new cars don't inherit older subscription age. */
    createdAt?: string | null;
}

export interface FinishedTripForDeduction {
    eventUidHash: string;
    vehicleJobId: string;
    startAt?: Date;
    endAt: Date;
    estimatedWallKwh: number | null;
    /** Return-leg wall kWh (0 for non-final chained stops); when present, replaces the 50% mid-trip fallback. */
    returnWallKwh?: number | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface FinishedDriveDeduction {
    vehicleJobId: string;
    socPct: number;
    /** Pre-clamp SoC trajectory (may be < 0) so unconfirmed charging reconciles against full driving deductions. */
    unclampedSocPct: number;
    recordedAt: Date;
}

const roundTwo = (value: number) => Math.round(value * 100) / 100;

// A completed event reappears in later feed windows, possibly reassigned to a
// different car. Only a previously stored trip can be charged. Deleting that
// row in the snapshot transaction consumes it without retaining an event ID.
export function mergeFinishedTripsForDeduction(
    cached: readonly FinishedTripForDeduction[],
    planned: readonly FinishedTripForDeduction[],
): FinishedTripForDeduction[] {
    const updates = new Map(planned.map(trip => [tripKey(trip), trip]));
    return cached.map(trip => updates.get(tripKey(trip)) ?? trip);
}

const MIN_DRIFT_PCT = 0.5;

function driftAnchor(car: VehiclePruneCar, latestMs: number | undefined, earliest: Date | null, nowMs: number) {
    if (latestMs !== undefined) return latestMs;
    const subscriptionMs = earliest?.getTime() ?? nowMs;
    const createdMs = car.createdAt ? Date.parse(car.createdAt) : Number.NaN;
    return Number.isFinite(createdMs) ? Math.max(subscriptionMs, createdMs) : subscriptionMs;
}

function batteryPercent(car: VehiclePruneCar, kwh: number) {
    return car.capacityKwh > 0 ? (kwh / car.capacityKwh) * 100 : 0;
}

/** With no finished trips, only a material baseline deduction can produce a snapshot. */
export function baselineDriftDue(car: VehiclePruneCar, latest: Date | null, earliest: Date | null, now: Date) {
    const anchor = driftAnchor(car, latest?.getTime(), earliest, now.getTime());
    return batteryPercent(car, baselineBatteryKwh(car.driving, anchor, now.getTime())) >= MIN_DRIFT_PCT;
}

/**
 * Pure helper computing SoC deductions for finished trips and prorated `dailyBaselineMiles`
 * since each car's latest snapshot (or earliest calendar subscription if no snapshot exists yet).
 */
export function computeFinishedDriveDeductions(params: {
    cars: readonly VehiclePruneCar[];
    latestSnapshots: ReadonlyMap<string, VehicleSocSnapshot>;
    /** Latest direct measurements so mid-trip corrections survive intervening drift syncs. */
    latestConfirmedAnchors?: ReadonlyMap<string, VehicleSocSnapshot>;
    finishedTrips: readonly FinishedTripForDeduction[];
    earliestSubscriptionCreatedAt: Date | null;
    now: Date;
}): FinishedDriveDeduction[] {
    const nowMs = params.now.getTime();
    const deductions: FinishedDriveDeduction[] = [];

    const tripsByCar = new Map<string, FinishedTripForDeduction[]>();
    for (const trip of params.finishedTrips) {
        const trips = tripsByCar.get(trip.vehicleJobId);
        if (trips) trips.push(trip);
        else tripsByCar.set(trip.vehicleJobId, [trip]);
    }

    for (const car of params.cars) {
        const latest = params.latestSnapshots.get(car.jobId) ?? null;
        const anchorMs = driftAnchor(car, latest ? Date.parse(latest.recordedAt) : undefined,
            params.earliestSubscriptionCreatedAt, nowMs);
        if (!Number.isFinite(anchorMs)) continue;

        const baseSoc = latest ? (latest.unclampedSocPct ?? latest.socPct) : car.initialStateOfCharge;
        const seenEvents = new Set<string>();
        let tripBatteryKwh = 0;
        let countedTrips = 0;
        let hadExcludedFinishedTrip = false;

        // If a manual/measured anchor was recorded while the event was already underway (after startAt),
        // the outbound leg is already reflected in that anchor; deduct only the remaining return leg.
        // Exclude `estimated_drift` and `detected_charge`, neither of which accounts for unfinished trips.
        const confirmedCandidate = params.latestConfirmedAnchors?.get(car.jobId) ?? latest;
        const confirmed = confirmedCandidate && confirmedCandidate.source !== 'estimated_drift'
            && confirmedCandidate.source !== 'detected_charge'
            ? confirmedCandidate
            : null;
        const confirmedMs = confirmed ? Date.parse(confirmed.recordedAt) : Number.NaN;

        for (const trip of tripsByCar.get(car.jobId) ?? []) {
            if (seenEvents.has(trip.eventUidHash)) continue;
            seenEvents.add(trip.eventUidHash);
            const endMs = trip.endAt.getTime();
            if (endMs <= anchorMs || endMs > nowMs) continue;
            if (trip.excluded) {
                hadExcludedFinishedTrip = true;
                continue;
            }
            if (trip.skipReason !== null || trip.estimatedWallKwh === null || trip.estimatedWallKwh <= 0) {
                continue;
            }
            const isMidTripCorrection =
                Number.isFinite(confirmedMs)
                && trip.startAt !== undefined
                && confirmedMs > trip.startAt.getTime()
                && confirmedMs <= endMs;
            const remainingWallKwh = isMidTripCorrection
                ? (trip.returnWallKwh !== undefined && trip.returnWallKwh !== null
                    ? Math.min(trip.estimatedWallKwh, Math.max(0, trip.returnWallKwh))
                    : trip.estimatedWallKwh * 0.5)
                : trip.estimatedWallKwh;
            tripBatteryKwh += remainingWallKwh * car.driving.chargingEfficiency;
            countedTrips += 1;
        }

        const totalBatteryKwh = tripBatteryKwh + baselineBatteryKwh(car.driving, anchorMs, nowMs);
        const dropPct = batteryPercent(car, totalBatteryKwh);
        if (countedTrips === 0 && !hadExcludedFinishedTrip && dropPct < MIN_DRIFT_PCT) continue;

        const rawSocPct = roundTwo(baseSoc - dropPct);
        deductions.push({
            vehicleJobId: car.jobId,
            socPct: Math.max(0, Math.min(100, rawSocPct)),
            unclampedSocPct: rawSocPct,
            recordedAt: params.now,
        });
    }

    return deductions;
}
