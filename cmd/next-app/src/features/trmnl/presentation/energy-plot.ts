import type { EnergyData } from '@/lib/db-types';
import type { TrmnlSolarForecast } from './types';
import { powerSeries, powerScale } from './power-series';

export function energyPlot(data: readonly EnergyData[], height: number, forecast?: TrmnlSolarForecast) {
    const width = 760;
    const bottomPadding = height <= 175 ? 28 : 36;
    if (data.length < 2 && !forecast) return null;
    const times = data.map(row => row.timestamp.getTime());
    const startTime = forecast?.todayStart.getTime() ?? times[0];
    const endTime = forecast?.axisEnd.getTime() ?? times[times.length - 1];
    const duration = Math.max(1, endTime - startTime);
    const series = powerSeries(data);
    const { yMaxKw, yRangeKw, yTicks } = powerScale(series, forecast?.peakKw ?? 0);
    const padding = {
        top: forecast ? 24 : 8,
        right: 10,
        bottom: bottomPadding,
        // Integer kW labels are intentionally short, so a fixed gutter is sufficient.
        left: 32
    };
    const chartWidth = width - padding.left - padding.right;
    const chartHeight = height - padding.top - padding.bottom;

    const getX = (ts: number) => padding.left + ((ts - startTime) / duration) * chartWidth;
    const getY = (kw: number) => padding.top + ((yMaxKw - kw) / yRangeKw) * chartHeight;
    const commands = times.map((time, i) => `${i === 0 ? 'M' : 'L'} ${getX(time)}`);
    const path = (values: number[]) => values.map((kw, i) => `${commands[i]} ${getY(kw)}`).join(' ');
    const forecastPath = forecast?.points.map((point, i) =>
        `${i === 0 ? 'M' : 'L'} ${getX(point.t).toFixed(2)} ${getY(point.kw).toFixed(2)}`
    ).join(' ');
    const nowX = forecast && forecast.now.getTime() < endTime ? getX(forecast.now.getTime()) : null;
    const plotBottom = height - padding.bottom;
    return {
        width, startTime, endTime, padding, chartWidth, getX, getY, yTicks, plotBottom, nowX, forecastPath,
        homePath: path(series.home), solarPath: path(series.solar), batteryPath: path(series.battery),
    };
}
