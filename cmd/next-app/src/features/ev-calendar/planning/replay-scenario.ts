import { chargeableGaps } from './home-windows';
import type { SmartShiftTariffSegmentDTO } from '@/features/load-planning/contracts';
import type { PlannedChargeSessionDTO } from '../contracts/forecast';
import { Conflict, optionsFor, type Scenario } from './timeline-alternatives';
import type { TimelineTrace } from './timeline-projection';
import { batteryAtTime, type ConsumptionEvent } from './driving-demand';
import { findBestWindow, formatChargeSession, maxWallForHomeDuration } from './charge-windows';

/** Replay the fixed prefix, then price each remaining session against the previous session's balance. */
export function replayScenario({
    scenario, trace, nowSec, events, currentBatteryKwh, initialBanks, powerKw,
    timeline, billingCycleEndSec, capacityKwh, chargingEfficiency, coveredThrough,
}: {
    scenario: Scenario;
    trace: TimelineTrace;
    nowSec: number;
    events: readonly ConsumptionEvent[];
    currentBatteryKwh: number;
    initialBanks: Map<string, number>;
    powerKw: number;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    billingCycleEndSec: number;
    capacityKwh: number;
    chargingEfficiency: number;
    coveredThrough: (addedKwh: number) => string;
}) {
    trace.keys = new Map();
    const sessions: PlannedChargeSessionDTO[] = [];
    let added = 0;
    let originalAdded = 0;
    let earliest = nowSec;
    let changed = false;
    let banks = initialBanks;
    for (const [index, original] of scenario.sessions.entries()) {
        const { key, charge, gain } = original;
        const edit = scenario.edits.find((e) => e.sessionKey === key);
        const start = Date.parse(charge.startAt) / 1000;
        const end = Date.parse(charge.endAt) / 1000;
        const deadline = Date.parse(charge.deadlineAt) / 1000;
        // Recover the unrounded target at this opportunity, even after an earlier skip.
        const originalLevel = batteryAtTime(events, currentBatteryKwh + originalAdded, start);
        originalAdded += gain;
        if (edit?.kind === 'skip') {
            earliest = Math.max(earliest, end);
            changed = true;
            continue;
        }
        const gap =
            edit && optionsFor(scenario, index, nowSec, trace.blocked ?? []).find((g) => g.gapKey === edit.gapKey);
        if (edit && !gap) throw new Conflict(key);
        const fixed = !changed && !edit;
        const lower = fixed ? start : Math.max(earliest, gap?.start ?? nowSec);
        const upper = fixed ? end : (gap?.end ?? deadline);
        const ceiling = Math.min(capacityKwh, originalLevel + gain);
        const windows = fixed ? [[start, end]] : chargeableGaps(lower, upper, trace.blocked ?? []);
        const choices = windows
            .flatMap(([from, to]) => {
                const level = batteryAtTime(events, currentBatteryKwh + added, from);
                const amount = fixed
                    ? gain
                    : Math.min(
                          Math.max(0, ceiling - level),
                          maxWallForHomeDuration(to - from, powerKw) * chargingEfficiency,
                      );
                if (amount < 1e-6) return [];
                const wallKwh = amount / chargingEfficiency;
                const result = findBestWindow({
                    earliestStartSec: from,
                    deadlineSec: to,
                    wallKwh,
                    powerKw,
                    timeline,
                    initialBanks: banks,
                    billingCycleEndSec,
                });
                return result ? [{ result, amount, wallKwh }] : [];
            })
            .sort((a, b) => b.amount - a.amount || a.result.best.cost - b.result.best.cost);
        if (!choices.length) throw new Conflict(key);
        const { result, amount, wallKwh } = choices[0];
        const before = batteryAtTime(events, currentBatteryKwh + added, result.best.startSec);
        added += amount;
        const session = fixed
            ? charge
            : formatChargeSession({
                  result,
                  wallKwh,
                  deadlineSec: deadline,
                  fromSocPct: (before * 100) / capacityKwh,
                  toSocPct: ((before + amount) * 100) / capacityKwh,
                  coveredThroughDate: coveredThrough(added),
              });
        if (charge.needsChargingStop) session.needsChargingStop = true;
        trace.gains.set(session, amount);
        trace.keys.set(session, key);
        sessions.push(session);
        banks = result.best.remainingBanks;
        earliest = result.best.endSec;
        changed ||= !!edit;
    }
    return { sessions, banks };
}
