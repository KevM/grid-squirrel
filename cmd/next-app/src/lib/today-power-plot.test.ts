import { expect, it } from 'vitest';
import { powerScale, powerSeries, todayPowerPlot } from './today-power-plot';

it('projects signed five-minute energy in chronological order without rounding', () => {
    const readings = powerSeries([
        { load_power: 100, solar_power: 0, battery_power: -75 },
        { load_power: 25, solar_power: 250, battery_power: 12.5 },
    ]);
    expect(readings).toEqual({ home: [1.2, 0.3], solar: [0, 3], battery: [-0.9, 0.15] });
    expect(powerScale(readings, 0)).toEqual({ yMaxKw: 4, yRangeKw: 6, yTicks: [-2, 0, 2, 4] });
});

it('allows a forecast-only plot and leaves headroom above its peak', () => {
    expect(powerScale(powerSeries([]), 5)).toEqual({ yMaxKw: 6, yRangeKw: 6, yTicks: [0, 3, 6] });
});

it('bounds the negative axis and avoids a duplicate midpoint on small scales', () => {
    expect(powerScale({ home: [0.2], solar: [0], battery: [-10] }, 0))
        .toEqual({ yMaxKw: 1, yRangeKw: 6, yTicks: [-5, 0, 1] });
});

const plot = {
    rows: [0, 500].map(t => ({
        timestamp: new Date(t), grid_power: -1000, battery_power: 0, load_power: 0, solar_power: 0,
    })),
    width: 100, height: 120, padding: { left: 0, top: 0, bottom: 0, right: 0 },
    startTime: 0, endTime: 1000, now: new Date(500),
};

it('keeps grid exports and fixed coordinate precision specific to Live', () => {
    const live = todayPowerPlot({ ...plot, display: 'live' });
    const device = todayPowerPlot({ ...plot, display: 'trmnl' });
    expect(live.yTicks).toEqual([-10, 0, 1, 2]);
    expect(live.homePath).toBe('M 0.00 20.00 L 50.00 20.00');
    expect(live.gridPath).toBe('M 0.00 140.00 L 50.00 140.00');
    expect(device.yTicks).toEqual([0, 1]);
    expect(device.gridPath).toBeUndefined();
    expect(device.homePath).toBe('M 0 120 L 50 120');
});

it.each(['live', 'trmnl'] as const)('uses the forecast axis for the %s now marker', display => {
    const forecast = { points: [{ t: 750, kw: 3 }], peakKw: 3 };
    const data = { ...plot, display, forecast, rows: [] };
    expect(todayPowerPlot(data)).toMatchObject({ forecastPath: 'M 75.00 30.00', nowX: 50 });
    expect(todayPowerPlot({ ...data, now: new Date(1000) }).nowX).toBeNull();
});
