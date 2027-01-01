import type { EnergyData } from '@/lib/db-types';
import { whToKilowatts } from '@/lib/energy-utils';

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

export function powerScale(series: ReturnType<typeof powerSeries>, forecastPeakKw: number) {
    let max = Math.max(0.1, forecastPeakKw);
    let min = 0;
    for (const values of Object.values(series)) {
        for (const value of values) {
            max = Math.max(max, value);
            min = Math.min(min, value);
        }
    }
    const yMaxKw = Math.max(1, Math.ceil(max * 1.10));
    const yMinKw = Math.floor(Math.max(-5, min * 1.15));
    const yTicks = [0];
    if (yMinKw < 0) yTicks.unshift(yMinKw);
    if (yMaxKw >= 2) yTicks.push(Math.round(yMaxKw / 2));
    yTicks.push(yMaxKw);
    return { yMaxKw, yRangeKw: yMaxKw - yMinKw, yTicks };
}
