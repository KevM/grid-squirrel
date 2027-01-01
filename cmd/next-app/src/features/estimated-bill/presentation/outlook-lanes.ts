import { formatBalanceLabel } from './bill-outlook-presentation';
import type { BillOutlookPoint } from '@/features/billing/domain/bill-outlook-history';
import type { BillOutlookViewModel } from '@/features/billing/contracts';

export interface OutlookLaneChartPoint {
    timeMs: number;
    isoDate: string;
    recordedKwh: number | null;
    projectedKwh: number | null;
}

export interface OutlookLane {
    key: string;
    tariffName: string;
    periodName: string;
    data: OutlookLaneChartPoint[];
    yDomain: [number, number];
}

type Period = BillOutlookPoint['periods'][number];
const periodKey = (p: Period) => JSON.stringify([p.tariffName, p.periodName]);

function balances(periods: readonly Period[], catalog?: Map<string, Period>) {
    const values = new Map<string, number>();
    for (const period of periods) {
        const key = periodKey(period);
        catalog?.set(key, period);
        // Preserve the first match when a source returns duplicate period names.
        if (!values.has(key)) values.set(key, period.netGridKwh);
    }
    return values;
}

export function buildOutlookLanes(model: BillOutlookViewModel) {
    const periods = new Map<string, Period>();
    function indexPoint(point: BillOutlookPoint) {
        return { date: point.date, timeMs: Date.parse(point.date), estimatedCost: point.estimatedCost,
            balances: balances(point.periods, periods) };
    }
    const recorded = model.recordedPoints.map(indexPoint);
    const projected = model.projectedPoints.map(indexPoint);
    const totals = balances(model.periodsSoFar);
    // The first projection overlaps the last recorded point.
    const scrubberPoints = [...recorded, ...projected.slice(1)];
    const byDate = new Map<number, number>();
    scrubberPoints.forEach(({ timeMs }, index) => {
        if (!byDate.has(timeMs)) byDate.set(timeMs, index);
    });

    function selectionIndex(date: string | null) {
        if (!date) return -1;
        const target = Date.parse(date);
        if (!Number.isFinite(target)) return -1;
        const exact = byDate.get(target);
        if (exact !== undefined) return exact;
        // An old selection may fall between points after the model refreshes.
        let best = -1;
        let distance = Infinity;
        scrubberPoints.forEach(({ timeMs }, index) => {
            const delta = Math.abs(timeMs - target);
            if (delta < distance) {
                best = index;
                distance = delta;
            }
        });
        return best;
    }

    // Align the recorded/projection boundary once across every lane.
    type Point = ReturnType<typeof indexPoint>;
    const aligned = new Map<number, { recorded?: Point; projected?: Point }>();
    for (const point of recorded) aligned.set(point.timeMs, { recorded: point });
    for (const point of projected) {
        aligned.set(point.timeMs, { ...aligned.get(point.timeMs), projected: point });
    }
    const timeline = [...aligned.entries()].sort(([a], [b]) => a - b);
    const entries = [...periods.entries()].sort(([a], [b]) => a.localeCompare(b));
    const distinctTariffsCount = new Set(entries.map(([, p]) => p.tariffName)).size;
    const lanes: OutlookLane[] = entries.map(([key, { tariffName, periodName }]) => {
        let low = 0;
        let high = 0;
        function value(point?: Point) {
            if (!point) return null;
            const kwh = point.balances.get(key) ?? 0;
            low = Math.min(low, kwh);
            high = Math.max(high, kwh);
            return kwh;
        }
        const data = timeline.map(([timeMs, pair]) => ({
            timeMs,
            isoDate: pair.recorded?.date ?? pair.projected!.date,
            recordedKwh: value(pair.recorded),
            projectedKwh: value(pair.projected),
        }));
        const pad = Math.max(2, (high - low) * 0.25);
        return { key, tariffName, periodName, data,
            yDomain: [low - pad, high + pad] };
    });

    function readout(key: string, selectedIndex: number) {
        const selected = scrubberPoints[selectedIndex];
        const selectedDotY = selected ? selected.balances.get(key) ?? 0 : null;
        const value = selectedDotY ?? totals.get(key);
        return { selectedDotY, laneSummary: value === undefined ? null : formatBalanceLabel(value) };
    }

    return { lanes, distinctTariffsCount, scrubberPoints, readout, selectionIndex };
}
