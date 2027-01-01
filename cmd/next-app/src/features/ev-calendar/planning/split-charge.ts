import { maxContiguousHomeDurationSec, MIN_CHARGE_SECONDS } from './home-windows';
import { batteryAtTime, earliestStartWithHeadroomSec, findFirstDeadline, type DayDemand } from './driving-demand';
import { findBestWindow, scoreWindow, maxWallForHomeDuration as wallCapacity, type ScoredWindow } from './charge-windows';

type Search = Parameters<typeof findBestWindow>[0];
type WindowResult = NonNullable<ReturnType<typeof findBestWindow>>;

/** Extra battery buffer added above the strict D1 reserve requirement when splitting an urgent charge. */
const URGENT_CHARGE_MARGIN_FRACTION = 0.05;
/** Minimum battery kWh deferred to Charge 2 for an urgent split to be worth evaluating. */
const MIN_SPLIT_REMAINING_BATTERY_KWH = 1.0;
/**
 * Minimum savings (in tariff currency) for the same total energy required to split a pre-D1 charge
 * into an urgent top-up plus a later cheaper session, preventing extra plug-ins for tiny savings.
 */
const MIN_SPLIT_SAVINGS = 0.5;

interface SplitCandidate {
    small1BatteryKwh: number;
    small1WallKwh: number;
    small1Window: WindowResult;
    small2BatteryKwh: number;
    small2WallKwh: number;
    small2Window: WindowResult;
    small2DeadlineSec: number;
    splitSavings: number;
}
interface SplitSearch {
    capacityKwh: number;
    chargingEfficiency: number;
    billingCycleEndSec: number;
    demands: readonly DayDemand[];
    events: Parameters<typeof batteryAtTime>[0];
    nowSec: number;
    currentBatteryKwh: number;
    floorKwh: number;
    targetKwh: number;
    horizonEndSec: number;
    unavailable: NonNullable<Search['awayIntervals']>;
    timeline: Search['timeline'];
    initialBanks: Search['initialBanks'];
    powerKw: number;
    d1Index: number;
    d1DeadlineSec: number;
    charge1EarliestSec: number;
    batteryBeforeD1: number;
    maxAddToFullBeforeD1: number;
    bigAddBatteryKwh: number;
    bigWallKwh: number;
    bigWindow: WindowResult;
}

// Compare an urgent top-up and later recovery against a single pre-departure charge.
// The caller owns session labels and commits only the winning export balances.
export function compareSplitCharge(input: SplitSearch) {
    const {
        demands, events, nowSec, currentBatteryKwh,
        floorKwh, targetKwh, horizonEndSec, unavailable,
        timeline, initialBanks, powerKw, d1Index,
        d1DeadlineSec, charge1EarliestSec, batteryBeforeD1, maxAddToFullBeforeD1,
        bigAddBatteryKwh, bigWallKwh, bigWindow,
        capacityKwh, chargingEfficiency, billingCycleEndSec,
    } = input;
    const maxWallForHomeDuration = (seconds: number) => wallCapacity(seconds, powerKw);
    let bestSplit: SplitCandidate | null = null;
    let avoidedMidWeekCandidate: SplitCandidate | null = null;
    let prevMinNeeded = -1;

    // Determine the buy-rate range available before D1 so we keep today's single-charge behavior
    // whenever the full pre-D1 charge already fits inside a cheaper pre-D1 window (e.g. weekday
    // Off-Peak when On-Peak also occurs before D1) rather than splitting to chase a weekend rate.
    let minPreD1BuyRate = Infinity;
    let maxPreD1BuyRate = -Infinity;
    for (const seg of timeline) {
        if (seg.end <= charge1EarliestSec || seg.start >= d1DeadlineSec) continue;
        minPreD1BuyRate = Math.min(minPreD1BuyRate, seg.buyRate);
        maxPreD1BuyRate = Math.max(maxPreD1BuyRate, seg.buyRate);
    }
    const hasCheaperPreD1Window = Number.isFinite(minPreD1BuyRate)
        && Number.isFinite(maxPreD1BuyRate)
        && minPreD1BuyRate < maxPreD1BuyRate - 0.005;

    // Advance one day per candidate. Keep subtraction order for reserve comparisons.
    let runningBattery = currentBatteryKwh;
    let minNeededThroughCover = 0;
    for (let coverIndex = 0; coverIndex < demands.length; coverIndex += 1) {
        runningBattery -= demands[coverIndex].totalBatteryKwh;
        minNeededThroughCover = Math.max(minNeededThroughCover, floorKwh - runningBattery);
        if (coverIndex < d1Index) continue;
        if (Math.abs(minNeededThroughCover - prevMinNeeded) <= 1e-6) continue;
        prevMinNeeded = minNeededThroughCover;

        const small1BatteryKwh = Math.min(
            maxAddToFullBeforeD1,
            bigAddBatteryKwh,
            minNeededThroughCover + capacityKwh * URGENT_CHARGE_MARGIN_FRACTION,
        );
        if (small1BatteryKwh <= 0 || bigAddBatteryKwh - small1BatteryKwh < MIN_SPLIT_REMAINING_BATTERY_KWH) {
            break;
        }

        const small1WallKwh = small1BatteryKwh / chargingEfficiency;
        const small1HeadroomCeiling = Math.min(
            capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryBeforeD1) + small1BatteryKwh),
        );
        const small1EarliestSec = earliestStartWithHeadroomSec(
            events,
            nowSec,
            currentBatteryKwh,
            small1BatteryKwh,
            small1HeadroomCeiling,
        );
        const small1Window = findBestWindow({
            earliestStartSec: small1EarliestSec,
            deadlineSec: d1DeadlineSec,
            wallKwh: small1WallKwh,
            powerKw,
            timeline,
            initialBanks,
            billingCycleEndSec: billingCycleEndSec,
            awayIntervals: unavailable,
        });
        if (!small1Window) continue;

        const d2SmallIndex = findFirstDeadline(demands, 0, currentBatteryKwh + small1BatteryKwh, floorKwh);
        if (d2SmallIndex !== null && d2SmallIndex <= d1Index) continue;

        const small2DeadlineSec = d2SmallIndex !== null
            ? demands[d2SmallIndex].firstDepartureSec
            : horizonEndSec;
        const coverTripEndSec = demands[coverIndex].tripCount > 0 && demands[coverIndex].consumptionEvents.length > 0
            ? Math.max(...demands[coverIndex].consumptionEvents.map(ev => ev.atSec))
            : 0;
        const small2BaseEarliestSec = Math.max(nowSec, small1Window.best.endSec, coverTripEndSec);
        if (small2BaseEarliestSec >= small2DeadlineSec) continue;

        const batteryAfterCover = (currentBatteryKwh + small1BatteryKwh)
            - demands.slice(0, coverIndex + 1).reduce((s, d) => s + d.totalBatteryKwh, 0);
        const batteryAtD2Small = d2SmallIndex !== null
            ? (currentBatteryKwh + small1BatteryKwh)
                - demands.slice(0, d2SmallIndex).reduce((s, d) => s + d.totalBatteryKwh, 0)
            : null;
        const minNeededForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, floorKwh - (batteryAtD2Small - demands[d2SmallIndex].totalBatteryKwh))
            : 0;
        const maxAddForD2Small = d2SmallIndex !== null && batteryAtD2Small !== null
            ? Math.max(0, capacityKwh - Math.max(0, batteryAtD2Small))
            : Math.max(0, capacityKwh - Math.max(0, batteryAfterCover));
        if (minNeededForD2Small > maxAddForD2Small + 1e-6) continue;

        let small2BatteryKwh = Math.min(
            maxAddForD2Small,
            Math.max(minNeededForD2Small, Math.max(0, targetKwh - Math.max(0, batteryAfterCover))),
        );
        if (small2BatteryKwh <= 0.1) continue;
        let small2WallKwh = small2BatteryKwh / chargingEfficiency;

        const small2HeadroomCeiling = Math.min(
            capacityKwh,
            Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + small2BatteryKwh),
        );
        let small2EarliestSec = earliestStartWithHeadroomSec(
            events,
            small2BaseEarliestSec,
            currentBatteryKwh + small1BatteryKwh,
            small2BatteryKwh,
            small2HeadroomCeiling,
        );
        let maxFeasibleWallForSmall2 = maxWallForHomeDuration(
            maxContiguousHomeDurationSec(small2EarliestSec, small2DeadlineSec, unavailable),
        );
        const minNeededWallForD2Small = minNeededForD2Small / chargingEfficiency;
        if (small2WallKwh > maxFeasibleWallForSmall2) {
            if (maxFeasibleWallForSmall2 < minNeededWallForD2Small - 1e-6) {
                const minHeadroomCeilingSmall2 = Math.min(
                    capacityKwh,
                    Math.max(targetKwh, Math.max(0, batteryAtD2Small ?? batteryAfterCover) + minNeededForD2Small),
                );
                const minEarliestSmall2 = earliestStartWithHeadroomSec(
                    events,
                    small2BaseEarliestSec,
                    currentBatteryKwh + small1BatteryKwh,
                    minNeededForD2Small,
                    minHeadroomCeilingSmall2,
                );
                if (minEarliestSmall2 < small2EarliestSec) {
                    const retryMaxWallSmall2 = maxWallForHomeDuration(
                        maxContiguousHomeDurationSec(minEarliestSmall2, small2DeadlineSec, unavailable),
                    );
                    if (retryMaxWallSmall2 >= minNeededWallForD2Small - 1e-6) {
                        const headroomAtRetrySmall2 = Math.max(
                            minNeededForD2Small,
                            minHeadroomCeilingSmall2
                                - batteryAtTime(events, currentBatteryKwh + small1BatteryKwh, minEarliestSmall2),
                        );
                        small2EarliestSec = minEarliestSmall2;
                        maxFeasibleWallForSmall2 = Math.min(
                            retryMaxWallSmall2,
                            headroomAtRetrySmall2 / chargingEfficiency,
                        );
                    }
                }
            }
            if (maxFeasibleWallForSmall2 >= minNeededWallForD2Small - 1e-6 && maxFeasibleWallForSmall2 > 0.1) {
                small2WallKwh = maxFeasibleWallForSmall2;
                small2BatteryKwh = small2WallKwh * chargingEfficiency;
            } else {
                continue;
            }
        }

        let small2Window = findBestWindow({
            earliestStartSec: small2EarliestSec,
            deadlineSec: small2DeadlineSec,
            wallKwh: small2WallKwh,
            powerKw,
            timeline,
            initialBanks: small1Window.best.remainingBanks,
            billingCycleEndSec: billingCycleEndSec,
            awayIntervals: unavailable,
        });
        if (!small2Window) continue;

        // Account for driving that completes after `coverIndex` but before Charge 2 starts so
        // Charge 2 still reaches the target when its cheapest window is later (e.g. Sunday).
        const batteryAtSmall2Start = batteryAtTime(
            events,
            currentBatteryKwh + small1BatteryKwh,
            small2Window.best.startSec,
        );
        if (batteryAtSmall2Start < batteryAfterCover - 0.1) {
            const desiredSmall2AtStart = Math.min(
                capacityKwh - batteryAtSmall2Start,
                Math.max(minNeededForD2Small, targetKwh - batteryAtSmall2Start),
            );
            const desiredSmall2WallAtStart = desiredSmall2AtStart / chargingEfficiency;
            if (desiredSmall2WallAtStart > small2WallKwh + 0.1) {
                const maxFeasibleAtStart = maxWallForHomeDuration(
                    maxContiguousHomeDurationSec(small2Window.best.startSec, small2DeadlineSec, unavailable),
                );
                const resizedWall = Math.min(desiredSmall2WallAtStart, maxFeasibleAtStart);
                if (resizedWall > small2WallKwh + 0.1) {
                    const resizedWindow = findBestWindow({
                        earliestStartSec: small2Window.best.startSec,
                        deadlineSec: small2DeadlineSec,
                        wallKwh: resizedWall,
                        powerKw,
                        timeline,
                        initialBanks: small1Window.best.remainingBanks,
                        billingCycleEndSec: billingCycleEndSec,
                        awayIntervals: unavailable,
                    });
                    if (resizedWindow) {
                        small2Window = resizedWindow;
                        small2WallKwh = resizedWall;
                        small2BatteryKwh = resizedWall * chargingEfficiency;
                    }
                }
            }
        }

        // Compare for the same total energy: when Charge 2 adds more energy than `deltaWallKwh`
        // (e.g. replenishing the D1 trip to reach target), price that non-deferred extra energy in
        // Charge 2's window against `bigWindow.best.remainingBanks` so both plans deliver the same
        // total kWh and account for export-cushion depletion.
        const deltaWallKwh = bigWallKwh - small1WallKwh;
        const marginalBigCost = bigWindow.best.cost - small1Window.best.cost;
        let splitSavings = 0;
        if (deltaWallKwh > 1e-6) {
            if (small2WallKwh <= deltaWallKwh + 1e-6) {
                const comparableBigCost = marginalBigCost * (small2WallKwh / deltaWallKwh);
                splitSavings = comparableBigCost - small2Window.best.cost;
            } else {
                const extraWallKwh = small2WallKwh - deltaWallKwh;
                const extraDurationSec = Math.max(MIN_CHARGE_SECONDS, Math.round((extraWallKwh / powerKw) * 3600));
                const extraCandidates = [
                    small2Window.best.startSec,
                    Math.max(small2Window.best.startSec, small2Window.best.endSec - extraDurationSec),
                ].map(startSec => scoreWindow({
                    startSec,
                    wallKwh: extraWallKwh,
                    durationSec: extraDurationSec,
                    timeline,
                    initialBanks: bigWindow.best.remainingBanks,
                    billingCycleEndSec,
                })).filter((w): w is ScoredWindow => w !== null);
                const extraCost = extraCandidates.length > 0
                    ? Math.min(...extraCandidates.map(w => w.cost))
                    : small2Window.best.cost * (extraWallKwh / small2WallKwh);
                splitSavings = (bigWindow.best.cost + extraCost) - (small1Window.best.cost + small2Window.best.cost);
            }
        }

        const candidate: SplitCandidate = {
            small1BatteryKwh,
            small1WallKwh,
            small1Window,
            small2BatteryKwh,
            small2WallKwh,
            small2Window,
            small2DeadlineSec,
            splitSavings,
        };
        if (d2SmallIndex !== null && !avoidedMidWeekCandidate) {
            avoidedMidWeekCandidate = candidate;
        }
        const marginalBigRate = deltaWallKwh > 1e-6 ? marginalBigCost / deltaWallKwh : 0;
        const bigFitsInCheapestPreD1Rate = hasCheaperPreD1Window && marginalBigRate <= minPreD1BuyRate + 0.005;
        if (!bigFitsInCheapestPreD1Rate && (!bestSplit || candidate.splitSavings > bestSplit.splitSavings + 0.005)) {
            bestSplit = candidate;
        }
    }

    return {
        bestSplit: bestSplit && bestSplit.splitSavings >= MIN_SPLIT_SAVINGS ? bestSplit : null,
        avoidedMidWeekCandidate,
    };
}
