import type { EnergyData } from '@/lib/db-types';
import { whToKilowatts } from '@/lib/energy-utils';

import type { TodayForecast } from './today-chart-forecast';

type Sample = Pick<EnergyData, 'load_power' | 'solar_power' | 'battery_power'>;

/** All three readings are five-minute energy totals, including signed battery flow. */
export function powerSeries(rows: readonly Sample[]) {
    const home: number[] = [];
    const solar: number[] = [];
    const battery: number[] = [];
    for (const row of rows) {
        home.push(whToKilowatts(row.load_power));
        solar.push(whToKilowatts(row.solar_power));
        battery.push(whToKilowatts(row.battery_power));
    }
    return { home, solar, battery };
}

export function powerScale(
    series: ReturnType<typeof powerSeries> & { grid?: number[] }, forecastPeakKw: number,
    bounds = { positiveFloor: 0.1, negativeLimit: -5 },
) {
    let max = Math.max(bounds.positiveFloor, forecastPeakKw);
    let min = 0;
    for (const values of Object.values(series)) {
        for (const value of values) {
            max = Math.max(max, value);
            min = Math.min(min, value);
        }
    }
    const yMaxKw = Math.max(1, Math.ceil(max * 1.10));
    const yMinKw = Math.floor(Math.max(bounds.negativeLimit, min * 1.15));
    const yTicks = [0];
    if (yMinKw < 0) yTicks.unshift(yMinKw);
    if (yMaxKw >= 2) yTicks.push(Math.round(yMaxKw / 2));
    yTicks.push(yMaxKw);
    return { yMaxKw, yRangeKw: yMaxKw - yMinKw, yTicks };
}

interface PlotInput {
    rows: readonly (Sample & Pick<EnergyData, 'timestamp' | 'grid_power'>)[];
    width: number;
    height: number;
    padding: { left: number; right: number; top: number; bottom: number };
    startTime: number;
    endTime: number;
    forecast?: Pick<TodayForecast, 'peakKw' | 'points'> | null;
    now?: Date;
    display: 'live' | 'trmnl';
}

/** Both displays plot five-minute energy on a common axis. Live also draws grid imports and exports. */
export function todayPowerPlot(input: PlotInput) {
    const { rows, width, height, padding, startTime, endTime, forecast, now, display } = input;
    const live = display === 'live';
    const duration = Math.max(1, endTime - startTime);
    const series = powerSeries(rows);
    const grid = live ? rows.map(row => whToKilowatts(row.grid_power)) : null;
    const { yMaxKw, yRangeKw, yTicks } = grid
        ? powerScale({ ...series, grid }, forecast?.peakKw ?? 0, { positiveFloor: 1, negativeLimit: -10 })
        : powerScale(series, forecast?.peakKw ?? 0);
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;
    const getX = (ts: number) => padding.left + ((ts - startTime) / duration) * chartWidth;
    const getY = (kw: number) => padding.top + ((yMaxKw - kw) / yRangeKw) * chartHeight;
    const coordinate = (value: number) => live ? value.toFixed(2) : String(value);
    // Every series shares the same timestamps. Project and format each x coordinate once.
    const commands = rows.map((row, i) => `${i === 0 ? 'M' : 'L'} ${coordinate(getX(row.timestamp.getTime()))}`);
    const path = (values: number[]) => values.map((kw, i) => `${commands[i]} ${coordinate(getY(kw))}`).join(' ');
    const forecastPath = forecast?.points.map((point, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(point.t).toFixed(2)} ${getY(point.kw).toFixed(2)}`
    ).join(' ');
    const nowX = forecast && now && now.getTime() < endTime ? getX(now.getTime()) : null;
    return {
        width, startTime, endTime, padding, chartWidth, getX, getY, yTicks, plotBottom: height - padding.bottom,
        nowX, forecastPath, gridPath: grid ? path(grid) : undefined,
        homePath: path(series.home), solarPath: path(series.solar), batteryPath: path(series.battery),
    };
}
