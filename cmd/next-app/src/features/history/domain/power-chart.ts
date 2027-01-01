import { smoothSoc } from '@/lib/soc-chart';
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
    const values = smoothSoc(data.map(row => row.batterySoc), 'left-to-right');
    return data.map((row, i) => ({
        ...row,
        time: parseDate(row.timestamp).getTime(),
        batterySocInterpolated: values[i] ?? null,
    }));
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
