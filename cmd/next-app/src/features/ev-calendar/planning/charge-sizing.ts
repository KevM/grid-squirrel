import { batteryAtTime, earliestStartWithHeadroomSec, type ConsumptionEvent } from './driving-demand';
import { maxContiguousHomeDurationSec } from './home-windows';
import { findBestWindow, maxWallForHomeDuration } from './charge-windows';

type ChargeRequest = Omit<Parameters<typeof findBestWindow>[0], 'wallKwh'> & {
    events: readonly ConsumptionEvent[];
    initialBatteryKwh: number;
    batteryBeforeDeadline: number;
    capacityKwh: number;
    targetKwh: number;
    minimumKwh: number;
    desiredKwh: number;
    chargingEfficiency: number;
    resize: { kind: 'first' } | { kind: 'recovery'; batteryAfterCover: number };
};

/** Try the target first. A smaller charge may fit before driving creates room for the target. */
export function sizeCharge(request: ChargeRequest) {
    const {
        events, initialBatteryKwh, batteryBeforeDeadline, targetKwh, capacityKwh, minimumKwh,
        desiredKwh, chargingEfficiency, deadlineSec, powerKw, awayIntervals = [], resize,
    } = request;
    const availableWall = (start: number) => maxWallForHomeDuration(
        maxContiguousHomeDurationSec(start, deadlineSec, awayIntervals), powerKw,
    );
    const fit = (amount: number) => {
        const ceiling = Math.min(capacityKwh, Math.max(targetKwh, Math.max(0, batteryBeforeDeadline) + amount));
        const start = earliestStartWithHeadroomSec(events, request.earliestStartSec, initialBatteryKwh, amount, ceiling);
        return { start, ceiling, limit: availableWall(start) };
    };
    const price = (earliestStartSec: number, wallKwh: number) => findBestWindow({
        earliestStartSec, deadlineSec, powerKw, wallKwh, awayIntervals,
        initialBanks: request.initialBanks, timeline: request.timeline, billingCycleEndSec: request.billingCycleEndSec,
    });

    const desired = fit(desiredKwh);
    let earliestStartSec = desired.start;
    let batteryKwh = desiredKwh;
    let wallKwh = desiredKwh / chargingEfficiency;
    let limit = desired.limit;
    if (wallKwh > limit) {
        const minimumWall = minimumKwh / chargingEfficiency;
        if (limit < minimumWall - 1e-6) {
            const retry = fit(minimumKwh);
            if (retry.start >= earliestStartSec || retry.limit < minimumWall - 1e-6) return null;
            earliestStartSec = retry.start;
            const room = Math.max(minimumKwh, retry.ceiling - batteryAtTime(events, initialBatteryKwh, retry.start));
            limit = Math.min(retry.limit, room / chargingEfficiency);
        }
        if (limit < minimumWall - 1e-6 || limit <= 0.1) return null;
        wallKwh = limit;
        batteryKwh = wallKwh * chargingEfficiency;
    }

    const window = price(earliestStartSec, wallKwh);
    if (!window) return null;
    const start = window.best.startSec;
    const atStart = batteryAtTime(events, initialBatteryKwh, start);
    const original = { earliestStartSec, batteryKwh, wallKwh, window, atStart };
    const baseline = resize.kind === 'first' ? initialBatteryKwh : resize.batteryAfterCover;
    if (atStart >= baseline - 0.1) return original;

    // The first session must fit the entire increase. Recovery may use the remaining
    // portion of the selected home window even when it cannot reach the target.
    const gain = Math.min(capacityKwh - atStart, Math.max(minimumKwh, targetKwh - atStart));
    const needed = gain / chargingEfficiency;
    if (needed <= wallKwh + 0.1 || (resize.kind === 'first' && needed > limit)) return original;
    const resizedWall = resize.kind === 'first' ? needed : Math.min(needed, availableWall(start));
    if (resizedWall <= wallKwh + 0.1) return original;
    const resized = price(start, resizedWall);
    if (!resized) return original;
    return {
        earliestStartSec, window: resized, wallKwh: resizedWall,
        batteryKwh: resize.kind === 'first' ? gain : resizedWall * chargingEfficiency,
        atStart: batteryAtTime(events, initialBatteryKwh, resized.best.startSec),
    };
}
