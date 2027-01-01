import type { EnergyData } from '@/lib/db-types';
import type { TrmnlSolarForecast } from './types';
import { todayPowerPlot } from '@/lib/today-power-plot';

export function energyPlot(data: readonly EnergyData[], height: number, forecast?: TrmnlSolarForecast) {
    const width = 760;
    const bottomPadding = height <= 175 ? 28 : 36;
    if (data.length < 2 && !forecast) return null;
    const padding = {
        top: forecast ? 24 : 8,
        right: 10,
        bottom: bottomPadding,
        // Integer kW labels are intentionally short, so a fixed gutter is sufficient.
        left: 32
    };
    return todayPowerPlot({
        display: 'trmnl', rows: data, width, height, padding, forecast, now: forecast?.now,
        startTime: forecast?.todayStart.getTime() ?? data[0].timestamp.getTime(),
        endTime: forecast?.axisEnd.getTime() ?? data[data.length - 1].timestamp.getTime(),
    });
}
