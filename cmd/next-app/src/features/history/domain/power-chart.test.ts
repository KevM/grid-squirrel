import { expect, it } from 'vitest';
import { allSeries, toggleSeries, batteryCheckpoints, chartClock, chartRows, hourTicks } from './power-chart';

const point = (timestamp: string, batterySoc?: number) => ({ timestamp, powerWatts: 0, batterySoc });

it('keeps missing battery readings absent until there is a measurement', () => {
    const input = [point('2026-07-01T01:00Z'), point('2026-07-01T01:05Z')];
    const clock = chartClock('UTC');
    expect(batteryCheckpoints(chartRows(input), clock)).toEqual([]);
    const rows = chartRows([...input, point('2026-07-01T01:10Z', 0)]);
    expect(rows.map(row => row.batterySocInterpolated)).toEqual([0, 0, 0]);
    expect(input[0].batterySoc).toBeUndefined();
});

it('preserves the chart’s left-to-right smoothing after filling gaps', () => {
    const rows = chartRows([point('2026-07-01T01:00Z', 10), point('2026-07-01T01:05Z'), point('2026-07-01T01:10Z', 70)]);
    expect(rows.map(row => row.batterySocInterpolated)).toEqual([40, 50, 160 / 3]);
});

it('aligns major ticks to site time in a fractional-offset zone', () => {
    const clock = chartClock('Asia/Kathmandu');
    const rows = chartRows([point('2026-07-01T01:05Z'), point('2026-07-01T02:15Z')]);
    const ticks = hourTicks(rows, clock);
    expect(ticks).toEqual([Date.parse('2026-07-01T01:15Z'), Date.parse('2026-07-01T02:15Z')]);
    expect(ticks.map(t => clock.tick(t).isMajor)).toEqual([false, true]);
});

it('retains each occurrence of the repeated hour', () => {
    const rows = chartRows([point('2026-11-01T06:00Z'), point('2026-11-01T07:00Z')]);
    expect(hourTicks(rows, chartClock('America/Chicago'))).toEqual(rows.map(row => row.time));
});

it('keeps the last visible trace enabled and allows a hidden trace back', () => {
    const grid = toggleSeries(toggleSeries(toggleSeries(allSeries, 'battery'), 'solar'), 'load');
    expect([...grid]).toEqual(['grid']);
    expect(toggleSeries(grid, 'grid')).toBe(grid);
    expect(toggleSeries(grid, 'load').size).toBe(2);
    expect(allSeries.size).toBe(4);
});

it('uses the selected clock for both parts of a tooltip across midnight', () => {
    const time = Date.parse('2026-01-01T02:30Z');
    const clock = chartClock('America/Chicago');
    expect(clock.tooltip(time).dateStr).toContain('2025');
    expect(clock.tooltip(time).timeStr).toContain('30');
    expect(chartClock('UTC').tooltip(time).dateStr).toContain('2026');
});
