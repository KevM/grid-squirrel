import { expect, it } from 'vitest';
import { baselineBatteryKwh } from './vehicle-soc';

it('prorates baseline driving by elapsed hours across a spring clock change', () => {
    const start = Date.parse('2026-03-08T00:00:00-06:00');
    const end = Date.parse('2026-03-09T00:00:00-05:00');
    expect(baselineBatteryKwh({ dailyBaselineMiles: 24, efficiencyMiPerKwh: 4 }, start, end)).toBe(5.75);
});

it('uses estimated efficiency and ignores future or invalid readings', () => {
    const driving = { dailyBaselineMiles: 33, efficiencyMiPerKwh: null };
    expect(baselineBatteryKwh(driving, 0, 43_200_000)).toBe(5);
    expect(baselineBatteryKwh(driving, 1, 0)).toBe(0);
    expect(baselineBatteryKwh(driving, NaN, 1)).toBe(0);
});
