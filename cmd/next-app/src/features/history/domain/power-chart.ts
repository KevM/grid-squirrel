import { buildSocCheckpoints } from '@/lib/soc-checkpoints';
import type { HistoryPowerPoint } from './history-chart';

export const powerSeries = [
    { series: 'load', label: 'Home', name: 'Home use (kW)', dataKey: 'powerWatts' },
    { series: 'solar', label: 'Solar', name: 'Solar (kW)', dataKey: 'solarWatts' },
    { series: 'battery', label: 'Battery', name: 'Battery (kW)', dataKey: 'batteryWatts' },
    { series: 'grid', label: 'Grid', name: 'Grid (kW)', dataKey: 'gridWatts' },
] as const;

// Helper to safely parse dates
const parseDate = (val: string | Date | number) => {
    if (typeof val === 'number') return new Date(val);
    if (val instanceof Date) return val;
    return new Date(String(val).replace(' ', 'T'));
};

export function chartRows(data: HistoryPowerPoint[]) {
    const baseRows = data.map(d => {
        const dt = parseDate(d.timestamp);
        return {
            ...d,
            time: dt.getTime(),
            batterySocInterpolated: typeof d.batterySoc === 'number' ? d.batterySoc : null as number | null,
        };
    });

    const knownIndexes: number[] = [];
    for (let i = 0; i < baseRows.length; i++) {
        if (typeof baseRows[i].batterySocInterpolated === 'number') knownIndexes.push(i);
    }
    if (knownIndexes.length === 0) return baseRows;

    const firstKnown = knownIndexes[0];
    const lastKnown = knownIndexes[knownIndexes.length - 1];

    for (let i = 0; i < firstKnown; i++) {
        baseRows[i].batterySocInterpolated = baseRows[firstKnown].batterySocInterpolated;
    }
    for (let i = lastKnown + 1; i < baseRows.length; i++) {
        baseRows[i].batterySocInterpolated = baseRows[lastKnown].batterySocInterpolated;
    }

    for (let k = 0; k < knownIndexes.length - 1; k++) {
        const leftIdx = knownIndexes[k];
        const rightIdx = knownIndexes[k + 1];
        const left = baseRows[leftIdx].batterySocInterpolated;
        const right = baseRows[rightIdx].batterySocInterpolated;
        if (left === null || right === null) continue;

        const span = rightIdx - leftIdx;
        if (span <= 1) continue;

        for (let i = leftIdx + 1; i < rightIdx; i++) {
            const t = (i - leftIdx) / span;
            baseRows[i].batterySocInterpolated = left + (right - left) * t;
        }
    }

    // Preserve the existing left-to-right smoothing, including previously smoothed values.
    const windowRadius = 2;
    for (let i = 0; i < baseRows.length; i++) {
        let sum = 0;
        let count = 0;
        for (let j = i - windowRadius; j <= i + windowRadius; j++) {
            if (j < 0 || j >= baseRows.length) continue;
            const v = baseRows[j].batterySocInterpolated;
            if (typeof v === 'number') {
                sum += v;
                count++;
            }
        }
        baseRows[i].batterySocInterpolated = count > 0 ? sum / count : null;
    }

    return baseRows;
}

export function chartClock(timeZone?: string) {
    const formatter = new Intl.DateTimeFormat('en-US', {
        hour: 'numeric', minute: 'numeric', hour12: false, timeZone,
    });
    const label = new Intl.DateTimeFormat([], { hour: 'numeric', timeZone });
    function tick(time: number) {
        const parts = formatter.formatToParts(time);
        const minute = Number(parts.find(p => p.type === 'minute')?.value);
        const hour = Number(parts.find(p => p.type === 'hour')?.value);
        return { minute, isMajor: minute === 0 && hour % 4 === 0 };
    }
    return {
        tick,
        label: (time: number) => label.format(time).toLowerCase().replace(' ', ''),
    };
}

type Clock = ReturnType<typeof chartClock>;
type Rows = ReturnType<typeof chartRows>;

export function hourTicks(rows: Rows, clock: Clock) {
    if (!rows.length) return [];
    const start = rows[0].time;
    const end = rows[rows.length - 1].time;
    const offset = (60 - clock.tick(start).minute) % 60;
    const ticks: number[] = [];
    for (let time = start + offset * 60_000; time <= end; time += 3_600_000) ticks.push(time);
    return ticks;
}

export function batteryCheckpoints(rows: Rows, clock: Clock) {
    const samples = [];
    const anchorTimestamps: number[] = [];
    for (const { time, batterySocInterpolated } of rows) {
        if (batterySocInterpolated === null) continue;
        samples.push({ timestamp: time, soc: batterySocInterpolated });
        if (clock.tick(time).isMajor) anchorTimestamps.push(time);
    }
    if (!samples.length) return [];
    return buildSocCheckpoints({
        samples,
        startTime: samples[0].timestamp,
        endTime: samples[samples.length - 1].timestamp,
        anchorTimestamps,
        baseAnchorMs: 4 * 60 * 60 * 1000,
        rapidAnchorMs: 2 * 60 * 60 * 1000,
        deltaThreshold: 20,
        rapidSegmentDeltaThreshold: 20,
    });
}
