import type { DayDemand } from './driving-demand';
import { maxContiguousHomeDurationSec, overlapsAway, type AwayInterval } from './home-windows';
import type { sizeCharge } from './charge-sizing';
import { maxWallForHomeDuration, scoreWindow } from './charge-windows';

interface FirstChargeInput {
    demands: readonly Pick<DayDemand, 'tripCount' | 'firstDepartureSec' | 'dayEndSec' | 'totalBatteryKwh'>[];
    d1Index: number;
    nowSec: number;
    unavailable: readonly AwayInterval[];
    currentBatteryKwh: number;
    floorKwh: number;
    capacityKwh: number;
    targetKwh: number;
    powerKw: number;
    chargingEfficiency: number;
}

/** Size against the battery approaching the first uncovered day, before comparing prices. */
export function firstChargeRequirements(input: FirstChargeInput) {
    const {
        demands, d1Index, nowSec, unavailable, currentBatteryKwh, floorKwh,
        capacityKwh, targetKwh, powerKw, chargingEfficiency,
    } = input;
    let consumedKwh = 0;
    for (let i = 0; i < d1Index; i++) consumedKwh += demands[i].totalBatteryKwh;
    const batteryBeforeD1 = currentBatteryKwh - consumedKwh;
    const minNeededForD1Battery = Math.max(0, floorKwh - (batteryBeforeD1 - demands[d1Index].totalBatteryKwh));
    const recovering = d1Index === 0 && demands[0].tripCount === 0 && currentBatteryKwh < floorKwh;
    const emptyRecovery = recovering && demands[0].totalBatteryKwh === 0;
    let d1DeadlineSec = demands[d1Index].firstDepartureSec;
    if (emptyRecovery) {
        // Only days without driving can wait for a distant trip.
        const nextTripDay = demands.find((d, idx) => idx > 0 && d.tripCount > 0);
        d1DeadlineSec = nextTripDay?.firstDepartureSec ?? demands[0].dayEndSec + 8 * 3600;
    } else if (recovering) {
        // Keep today's mileage deadline whenever possible. A late start may
        // need overnight charging, bounded by tomorrow's first driving need.
        const needed = floorKwh + demands[0].totalBatteryKwh - currentBatteryKwh;
        const canRecoverBy = (end: number) => maxWallForHomeDuration(
            maxContiguousHomeDurationSec(nowSec, end, unavailable), powerKw,
        ) * chargingEfficiency >= needed - 1e-6;
        if (!canRecoverBy(d1DeadlineSec)) {
            d1DeadlineSec = canRecoverBy(demands[0].dayEndSec) ? demands[0].dayEndSec
                : Math.min(demands[1].firstDepartureSec, demands[0].dayEndSec + 8 * 3600);
        }
    }
    const availableKwh = Math.max(0, batteryBeforeD1);
    const maxAddToFullBeforeD1 = Math.max(0, capacityKwh - availableKwh);
    const desiredTargetBeforeD1 = Math.max(0, targetKwh - availableKwh);
    const desiredKwh = Math.min(maxAddToFullBeforeD1, Math.max(minNeededForD1Battery, desiredTargetBeforeD1));
    return {
        recovering, emptyRecovery, d1DeadlineSec, batteryBeforeD1, minNeededForD1Battery,
        maxAddToFullBeforeD1, desiredKwh,
    };
}

/** Keep fractional percentages until the session is formatted for the wire. */
export function chargePercentages(beforeKwh: number, addedKwh: number, capacityKwh: number) {
    const fromSocPct = Math.max(0, (beforeKwh / capacityKwh) * 100);
    const toSocPct = Math.min(100, fromSocPct + (addedKwh / capacityKwh) * 100);
    return { fromSocPct, toSocPct };
}

type RecoveryInput = Pick<FirstChargeInput, 'powerKw' | 'chargingEfficiency' | 'targetKwh' | 'unavailable'>
    & Pick<Parameters<typeof scoreWindow>[0], 'timeline' | 'initialBanks' | 'billingCycleEndSec'>
    & {
        first: NonNullable<ReturnType<typeof sizeCharge>>;
        tomorrow: FirstChargeInput['demands'][number];
        minNeededForD1Battery: number;
    };

/** Extend a slow recovery past the usual morning proxy only when there is no booked trip. */
export function extendSlowRecovery(input: RecoveryInput) {
    const { first, tomorrow, minNeededForD1Battery, chargingEfficiency, powerKw, targetKwh, unavailable } = input;
    if (tomorrow.tripCount !== 0 || first.window.best.endSec !== tomorrow.firstDepartureSec) return null;
    const needed = minNeededForD1Battery + tomorrow.totalBatteryKwh;
    if (needed <= first.batteryKwh + 1e-6 || first.atStart + needed > targetKwh) return null;
    const wallKwh = needed / chargingEfficiency;
    const startSec = first.window.best.startSec;
    const durationSec = Math.ceil(wallKwh / powerKw * 3600);
    const endSec = startSec + durationSec;
    if (endSec > tomorrow.dayEndSec || overlapsAway(startSec, endSec, unavailable)) return null;
    const window = scoreWindow({
        startSec, durationSec, wallKwh, timeline: input.timeline, initialBanks: input.initialBanks,
        billingCycleEndSec: input.billingCycleEndSec,
    });
    return window ? { window, needed, wallKwh } : null;
}
