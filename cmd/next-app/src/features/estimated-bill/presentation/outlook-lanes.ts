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

export function buildScrubberPoints(model: BillOutlookViewModel): BillOutlookPoint[] {
    return [...model.recordedPoints, ...model.projectedPoints.slice(1)];
}

export function buildOutlookLanes(model: BillOutlookViewModel): {
    lanes: OutlookLane[];
    distinctTariffsCount: number;
} {
    const periodMap = new Map<string, { tariffName: string; periodName: string }>();
    for (const point of [...model.recordedPoints, ...model.projectedPoints]) {
        for (const period of point.periods) {
            const key = JSON.stringify([period.tariffName, period.periodName]);
            if (!periodMap.has(key)) {
                periodMap.set(key, {
                    tariffName: period.tariffName,
                    periodName: period.periodName,
                });
            }
        }
    }

    const entries = [...periodMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
    const distinctTariffs = new Set(entries.map(([, meta]) => meta.tariffName));

    const lanes: OutlookLane[] = entries.map(([key, meta]) => {
        const byTime = new Map<number, OutlookLaneChartPoint>();
        const values: number[] = [0];

        const periodKwh = (point: BillOutlookPoint): number => {
            const match = point.periods.find(
                (p) => p.tariffName === meta.tariffName && p.periodName === meta.periodName,
            );
            return match?.netGridKwh ?? 0;
        };

        for (const point of model.recordedPoints) {
            const timeMs = Date.parse(point.date);
            const kwh = periodKwh(point);
            values.push(kwh);
            byTime.set(timeMs, {
                timeMs,
                isoDate: point.date,
                recordedKwh: kwh,
                projectedKwh: null,
            });
        }

        for (const point of model.projectedPoints) {
            const timeMs = Date.parse(point.date);
            const kwh = periodKwh(point);
            values.push(kwh);
            const existing = byTime.get(timeMs);
            if (existing) {
                existing.projectedKwh = kwh;
            } else {
                byTime.set(timeMs, {
                    timeMs,
                    isoDate: point.date,
                    recordedKwh: null,
                    projectedKwh: kwh,
                });
            }
        }

        const low = Math.min(...values);
        const high = Math.max(...values);
        const pad = Math.max(2, (high - low) * 0.25);

        return {
            key,
            tariffName: meta.tariffName,
            periodName: meta.periodName,
            data: [...byTime.values()].sort((a, b) => a.timeMs - b.timeMs),
            yDomain: [low - pad, high + pad],
        };
    });

    return { lanes, distinctTariffsCount: distinctTariffs.size };
}
