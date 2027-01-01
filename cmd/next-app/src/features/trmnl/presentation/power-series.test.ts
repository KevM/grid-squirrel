import { expect, it } from 'vitest';
import { powerScale, powerSeries } from './power-series';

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
