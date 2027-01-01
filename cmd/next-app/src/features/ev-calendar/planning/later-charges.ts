import type { SmartShiftTariffSegmentDTO } from '@/features/load-planning/contracts';
import type { PlannedChargeSessionDTO } from '../contracts/forecast';
import { maxContiguousHomeDurationSec, overlapsAway, type AwayInterval } from './home-windows';
import { findBestWindow, type formatChargeSession, maxWallForHomeDuration as wallCapacity } from './charge-windows';
import {
    batteryAtTime, earliestStartWithHeadroomSec, findFirstDeadline, type ConsumptionEvent, type DayDemand,
} from './driving-demand';

// Both inputs are chronological. Include drives ending exactly at a plug-in boundary.
// Accumulate forward to preserve the summation order even when allocating backwards.
export function cumulativeDriving(events: readonly ConsumptionEvent[], times: readonly number[]): number[] {
    let index = 0;
    let used = 0;
    return times.map(time => {
        while (index < events.length && events[index].atSec <= time) {
            used += events[index++].batteryKwh;
        }
        return used;
    });
}

interface PlanContext {
    demands: readonly DayDemand[];
    events: readonly ConsumptionEvent[];
    unavailable: readonly AwayInterval[];
    timeline: readonly SmartShiftTariffSegmentDTO[];
    initialBanks: Map<string, number>;
    billingCycleEndSec: number;
    nowSec: number;
    currentBatteryKwh: number;
    floorKwh: number;
    targetKwh: number;
    capacityKwh: number;
    chargingEfficiency: number;
    powerKw: number;
    slow: boolean;
    recovering: boolean;
    emptyRecovery: boolean;
    d1DeadlineSec: number;
    buildChargeSessionDTO: typeof formatChargeSession;
    coveredThrough: (addedKwh: number) => string;
}

/** Continue a priced prefix, replacing it only if an earlier start improves the plan. */
export function planLaterCharges(
    context: PlanContext,
    prefix: PlannedChargeSessionDTO[], added: number, banks: Map<string, number>, earliest: number,
) {
    const {
        demands, events, unavailable, timeline, initialBanks, billingCycleEndSec, nowSec,
        currentBatteryKwh, floorKwh, targetKwh, capacityKwh, chargingEfficiency, powerKw,
        slow, recovering, emptyRecovery, d1DeadlineSec, buildChargeSessionDTO, coveredThrough,
    } = context;
    const maxWallForHomeDuration = (seconds: number) => wallCapacity(seconds, powerKw);
    let sessions = [...prefix];
    // Use the same deadline for allocating energy and validating the result.
    const firstDrive = demands.find(day => day.tripCount > 0 || day.totalBatteryKwh > 0);
    const firstTripSec = firstDrive?.tripCount ? firstDrive.firstDepartureSec : nowSec;
    const reserveDeadline = recovering ? d1DeadlineSec : firstTripSec;
    const earlierDeadline = (day: DayDemand) => Math.max(day.firstDepartureSec, reserveDeadline);
    let needsChargingStop = false;
    let previous = -1;
    while (true) {
        const available = currentBatteryKwh + added;
        const index = findFirstDeadline(demands, 0, available, floorKwh);
        if (index === null || index <= previous) break;
        previous = index;
        const block = demands[index];
        const before = available - demands.slice(0, index).reduce((sum, day) => sum + day.totalBatteryKwh, 0);
        const headroom = Math.max(0, capacityKwh - before);
        const required = floorKwh + block.totalBatteryKwh - before;
        needsChargingStop = required > headroom + 1e-6;
        if (headroom < 1e-6) break;
        const minimum = Math.min(required, headroom);
        const desired = Math.min(headroom, Math.max(minimum, targetKwh - before));
        const ceiling = Math.min(capacityKwh, Math.max(targetKwh, before + desired));
        const deadlineSec = block.firstDepartureSec;
        const fit = (amount: number) => {
            const start = earliestStartWithHeadroomSec(events, earliest, available, amount, ceiling);
            const gap = maxContiguousHomeDurationSec(start, deadlineSec, unavailable);
            const room = Math.max(0, ceiling - batteryAtTime(events, available, start));
            const wall = Math.min(room / chargingEfficiency, maxWallForHomeDuration(gap));
            return { start, wall };
        };
        let slot = fit(desired);
        if (slot.wall * chargingEfficiency < minimum - 1e-6) slot = fit(minimum);
        const wallKwh = Math.min(desired / chargingEfficiency, slot.wall);
        const short = wallKwh * chargingEfficiency < minimum - 1e-6;

        // Work backwards from departure. The cumulative charge before any
        // boundary must fit even if all later charging is still outstanding.
        const homeSlots = (startAt: number, alreadyAdded: number) => {
            const boundaries = new Set([startAt, deadlineSec]);
            const rescheduling = startAt < earliest;
            const earlierDays = demands.slice(0, index);
            if (rescheduling) {
                for (const day of earlierDays) boundaries.add(earlierDeadline(day));
            }
            for (const event of events) boundaries.add(event.atSec);
            for (const away of unavailable) {
                boundaries.add(away.startSec);
                boundaries.add(away.endSec);
            }
            const times = [...boundaries].filter(t => t >= startAt && t <= deadlineSec).sort((a, b) => a - b);
            const usedAt = cumulativeDriving(events, times);
            const windows = [];
            let remaining = minimum + added - alreadyAdded;
            for (let i = times.length - 1; i > 0 && remaining > 1e-6; i--) {
                const start = times[i - 1];
                const end = times[i];
                if (overlapsAway(start, end, unavailable)) continue;
                // Do not clamp the uncharged projection to zero here. Earlier
                // sessions still have to supply intervening driving energy.
                const used = usedAt[i - 1];
                const room = capacityKwh - currentBatteryKwh - alreadyAdded + used;
                remaining = Math.min(remaining, room);
                // Reserve enough of the total for earlier departures.
                const reserve = rescheduling && start >= reserveDeadline ? Math.max(0, earlierDays.reduce(
                    (sum, day) => earlierDeadline(day) <= start ? sum + day.totalBatteryKwh : sum,
                    floorKwh - currentBatteryKwh,
                )) : 0;
                const wall = Math.min((remaining - reserve) / chargingEfficiency, maxWallForHomeDuration(end - start));
                if (wall <= 0) continue;
                windows.push({ start, end, wallKwh: wall });
                remaining -= wall * chargingEfficiency;
            }
            return windows.reverse();
        };

        const slots = short ? homeSlots(earliest, added) : [{ start: slot.start, end: deadlineSec, wallKwh }];
        const price = (windows: typeof slots, prior: number, balance: Map<string, number>) => {
            const charges: PlannedChargeSessionDTO[] = [];
            let meetsDeadlines = true;
            const dependent: PlannedChargeSessionDTO[] = [];
            for (const window of windows) {
                const result = findBestWindow({
                    earliestStartSec: window.start, deadlineSec: window.end, wallKwh: window.wallKwh,
                    powerKw, timeline, initialBanks: balance,
                    billingCycleEndSec, awayIntervals: unavailable,
                });
                if (!result) continue;
                const atStart = batteryAtTime(events, currentBatteryKwh + prior, result.best.startSec);
                const gain = window.wallKwh * chargingEfficiency;
                const due = findFirstDeadline(demands, 0, currentBatteryKwh + prior, floorKwh);
                if (due !== null && due < index && earlierDeadline(demands[due]) < result.best.endSec) {
                    meetsDeadlines = false;
                }
                prior += gain;
                balance = result.best.remainingBanks;
                const session = buildChargeSessionDTO({
                    result, deadlineSec: window.end, wallKwh: window.wallKwh,
                    fromSocPct: 100 * atStart / capacityKwh,
                    toSocPct: Math.min(100, 100 * (atStart + gain) / capacityKwh),
                    coveredThroughDate: coveredThrough(prior),
                });
                if (due === index) dependent.push(session);
                charges.push(session);
            }
            return { charges, prior, balance, meetsDeadlines, dependent };
        };
        let priced = price(slots, added, banks);
        // A later drive may require charging earlier than the cheapest first session.
        // Reprice from the original banks and keep the replacement only if it
        // improves departure energy without missing any earlier deadline.
        if (short && sessions.length > 0
            && priced.prior < added + minimum - 1e-6) {
            const alternative = price(homeSlots(nowSec, 0), 0, initialBanks);
            // If both plans fall short, keep the recovery energy before the first
            // trip. A plan covering every deadline may move surplus energy later.
            const stillShort = alternative.prior + 1e-6 < added + required;
            const firstTrip = stillShort && recovering && !emptyRecovery
                ? demands.slice(0, index).find(day => day.tripCount > 0) : undefined;
            const beforeTrip = (charges: PlannedChargeSessionDTO[]) => charges.reduce((sum, charge) =>
                firstTrip && Date.parse(charge.endAt) <= firstTrip.firstDepartureSec * 1000
                    ? sum + charge.wallKwh : sum, 0);
            const preservesRecovery = !firstTrip || beforeTrip(alternative.charges) + 1e-6 >= beforeTrip(sessions);
            if (alternative.meetsDeadlines && preservesRecovery && alternative.prior > priced.prior + 1e-6) {
                sessions = [];
                priced = alternative;
            }
        }
        if ((slow || short) && priced.prior + 1e-6 < added + required) needsChargingStop = true;
        if (needsChargingStop) {
            for (const session of priced.dependent) session.needsChargingStop = true;
        }
        sessions.push(...priced.charges);
        added = priced.prior;
        banks = priced.balance;
        const last = priced.charges.at(-1);
        if (!last) break;
        earliest = Date.parse(last.endAt) / 1000;
        // An unknown public charge cannot be priced or credited to the home.
        if (needsChargingStop) break;
    }
    return { sessions, banks, needsChargingStop };
}
