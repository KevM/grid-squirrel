import { intervalSweep } from './interval-sweep';
import { formatTouName } from '@/lib/format-utils';
import type { SmartShiftTariffSegmentDTO } from '@/features/smart-shift/contracts';
import type { PlannedChargeSessionDTO } from '../contracts/forecast';
import { priceSlice, preferred } from './charge-window-rules';
import { bankKey } from './export-banks';
import { HALF_HOUR_SECONDS, roundOne, roundTwo } from './planning-units';

export interface ScoredWindow {
    startSec: number;
    endSec: number;
    cost: number;
    exportCushionKwh: number;
    gridKwh: number;
    periodName: string;
    remainingBanks: Map<string, number>;
}

interface WindowInput {
    startSec: number;
    wallKwh: number;
    durationSec: number;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    initialBanks: ReadonlyMap<string, number>;
    billingCycleEndSec: number;
}

export function scoreWindow(params: WindowInput): ScoredWindow | null {
    return priceWindow(params, params.timeline);
}

function priceWindow(params: WindowInput, segments: Iterable<SmartShiftTariffSegmentDTO>): ScoredWindow | null {
    if (params.wallKwh <= 0 || params.durationSec <= 0) return null;
    const endSec = params.startSec + params.durationSec;
    const banks = new Map(params.initialBanks);
    const powerKw = params.wallKwh / (params.durationSec / 3600);

    let pricedSeconds = 0;
    let cost = 0;
    let exportCushionKwh = 0;
    let gridKwh = 0;
    const kwhByPeriod = new Map<string, number>();

    for (const seg of segments) {
        const overlapStart = Math.max(seg.start, params.startSec);
        const overlapEnd = Math.min(seg.end, endSec);
        const overlapSec = overlapEnd - overlapStart;
        if (overlapSec <= 0) continue;

        pricedSeconds += overlapSec;

        const key = bankKey(seg.tariffName, seg.periodKey);
        const bank = banks.get(key) ?? 0;
        const slice = priceSlice(overlapStart, overlapEnd, params.billingCycleEndSec,
            powerKw, bank, seg.buyRate, seg.sellRate);
        if (slice.current > 0) banks.set(key, bank - slice.current);
        cost += slice.cost;
        exportCushionKwh += slice.cushion;
        gridKwh += slice.current - slice.cushion + slice.later;
        kwhByPeriod.set(seg.name, (kwhByPeriod.get(seg.name) ?? 0) + slice.current + slice.later);
    }

    // A partial tariff window would make missing energy look free.
    if (pricedSeconds !== params.durationSec) return null;

    let dominantPeriod = '';
    let maxKwh = -1;
    for (const [name, kwh] of kwhByPeriod.entries()) {
        if (kwh > maxKwh) {
            maxKwh = kwh;
            dominantPeriod = name;
        }
    }

    return {
        startSec: params.startSec,
        endSec,
        // Splitting a price across midnight can put an exact half-cent just below the tie.
        cost: roundTwo(cost + 1e-10),
        exportCushionKwh: roundOne(exportCushionKwh),
        gridKwh: roundOne(gridKwh),
        periodName: formatTouName(dominantPeriod),
        remainingBanks: banks,
    };
}

export interface AwayInterval {
    startSec: number;
    endSec: number;
}

export function overlapsAway(startSec: number, endSec: number, awayIntervals: readonly AwayInterval[]): boolean {
    return awayIntervals.some(away => away.startSec < endSec && away.endSec > startSec);
}

export function maxContiguousHomeDurationSec(
    earliestStartSec: number,
    deadlineSec: number,
    awayIntervals: readonly AwayInterval[],
): number {
    if (deadlineSec <= earliestStartSec) return 0;
    const clamped = awayIntervals
        .filter(interval => interval.endSec > earliestStartSec && interval.startSec < deadlineSec)
        .map(interval => ({
            startSec: Math.max(earliestStartSec, interval.startSec),
            endSec: Math.min(deadlineSec, interval.endSec),
        }))
        .sort((a, b) => a.startSec - b.startSec);

    let maxGap = 0;
    let cursor = earliestStartSec;
    for (const interval of clamped) {
        if (interval.startSec > cursor) {
            maxGap = Math.max(maxGap, interval.startSec - cursor);
        }
        cursor = Math.max(cursor, interval.endSec);
    }
    if (deadlineSec > cursor) {
        maxGap = Math.max(maxGap, deadlineSec - cursor);
    }
    return maxGap;
}

export function findBestWindow(params: {
    earliestStartSec: number;
    deadlineSec: number;
    wallKwh: number;
    powerKw: number;
    timeline: readonly SmartShiftTariffSegmentDTO[];
    initialBanks: ReadonlyMap<string, number>;
    billingCycleEndSec: number;
    awayIntervals?: readonly AwayInterval[];
}): { best: ScoredWindow; baseline: ScoredWindow } | null {
    const durationSec = Math.max(300, Math.round((params.wallKwh / params.powerKw) * 3600));
    const latestStartSec = params.deadlineSec - durationSec;
    if (latestStartSec < params.earliestStartSec) return null;

    const away = params.awayIntervals ?? [];
    const firstGrid = Math.ceil(params.earliestStartSec / HALF_HOUR_SECONDS) * HALF_HOUR_SECONDS;
    const candidateSet = new Set<number>([params.earliestStartSec, latestStartSec]);
    for (let t = firstGrid; t <= latestStartSec; t += HALF_HOUR_SECONDS) {
        candidateSet.add(t);
    }
    // Rate changes do not always coincide with the half-hour sampling grid.
    for (const { start } of params.timeline) {
        if (start >= params.earliestStartSec && start <= latestStartSec) candidateSet.add(start);
    }
    for (const trip of away) {
        if (trip.endSec >= params.earliestStartSec && trip.endSec <= latestStartSec) {
            candidateSet.add(trip.endSec);
        }
        const beforeTrip = trip.startSec - durationSec;
        if (beforeTrip >= params.earliestStartSec && beforeTrip <= latestStartSec) {
            candidateSet.add(beforeTrip);
        }
    }
    const candidates = [...candidateSet]
        .filter(startSec => !overlapsAway(startSec, startSec + durationSec, away))
        .sort((a, b) => a - b);
    let baseline: ScoredWindow | null = null;
    let best: ScoredWindow | null = null;
    // Starts are chronological. Expired rates can never price a later candidate.
    const rates = intervalSweep(params.timeline, rate => rate.start, rate => rate.end);
    for (const startSec of candidates) {
        const scored = priceWindow({
            startSec,
            wallKwh: params.wallKwh,
            durationSec,
            timeline: params.timeline,
            initialBanks: params.initialBanks,
            billingCycleEndSec: params.billingCycleEndSec,
        }, rates(startSec, startSec + durationSec));
        if (!scored) continue;
        // Candidates are chronological, so the last complete price is the baseline.
        baseline = scored;
        // Earliest start wins ties within $0.005.
        if (!best || preferred(scored.cost, best.cost)) {
            best = scored;
        }
    }

    return best && baseline ? { best, baseline } : null;
}

export function formatChargeSession(params: {
    result: { best: ScoredWindow; baseline: ScoredWindow };
    deadlineSec: number;
    wallKwh: number;
    fromSocPct: number;
    toSocPct: number;
    coveredThroughDate: string;
}): PlannedChargeSessionDTO {
    const { best, baseline } = params.result;
    return {
        startAt: new Date(best.startSec * 1000).toISOString(),
        endAt: new Date(best.endSec * 1000).toISOString(),
        deadlineAt: new Date(params.deadlineSec * 1000).toISOString(),
        wallKwh: roundOne(params.wallKwh),
        fromSocPct: Math.round(params.fromSocPct),
        toSocPct: Math.round(params.toSocPct),
        periodName: best.periodName,
        estimatedCost: best.cost,
        baselineCost: baseline.cost,
        estimatedSavings: Math.max(0, roundTwo(baseline.cost - best.cost)),
        usesExportCushion: best.exportCushionKwh >= 0.1,
        exportCushionKwh: best.exportCushionKwh,
        gridKwh: best.gridKwh,
        coveredThroughDate: params.coveredThroughDate,
    };
}

/** Five minutes is the shortest schedulable session. Round down to stay inside the window. */
export function maxWallForHomeDuration(homeSec: number, powerKw: number): number {
    return homeSec >= 300 ? Math.floor(((homeSec / 3600) * powerKw) * 10000) / 10000 : 0;
}
