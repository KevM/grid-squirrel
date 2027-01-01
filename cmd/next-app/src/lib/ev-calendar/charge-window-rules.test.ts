import { expect, it } from 'vitest';
import { preferred, priceSlice, projectBattery } from './charge-window-rules';

it('expires the cushion partway through a rate and keeps the earlier half-cent tie', () => {
    const slice = priceSlice(0, 3600, 1800, 8, 10, 0.4, 0.1);
    expect(slice).toEqual({ current: 4, later: 4, cushion: 4, cost: 2 });
    expect(preferred(1.995, 2)).toBe(false);
    expect(preferred(1.99, 2)).toBe(true);
});

it('projects pre-adjusted demand once and reuses scratch memory after growth', () => {
    const events = Array.from({ length: 5000 }, (_, atSec) => ({ atSec, batteryKwh: 0.5 }));
    expect(projectBattery(events, 10, 2)).toBe(8.5);
    expect(projectBattery(events, 10, 2, 3, 10)).toBe(5);
    expect(projectBattery([], 7, 2)).toBe(7);
    expect(priceSlice(0, 3600, 3600, 8, -3, 0.4, 0.1).cost).toBeCloseTo(3.2);
});
