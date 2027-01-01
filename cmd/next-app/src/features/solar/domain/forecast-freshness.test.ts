import { expect, it } from 'vitest';
import { forecastFreshness, usableForPlanning } from './forecast-freshness';

const hour = 3_600_000;
it.each([
  [-1, 'expired'], [0, 'fresh'], [3 * hour - 1, 'fresh'], [3 * hour, 'stale'],
  [6 * hour, 'stale'], [6 * hour + 1, 'expired'], [NaN, 'expired'],
] as const)('classifies a forecast aged %s ms as %s', (age, expected) => {
  expect(forecastFreshness(age)).toBe(expected);
  expect(usableForPlanning({
    status: 'ready', fetchedAtSec: 0, intervals: [], attribution: { label: '', url: '' },
  }, new Date(age))).toBe(expected !== 'expired');
});

it('excludes missing forecasts', () => {
  expect(usableForPlanning({ status: 'none' }, new Date())).toBe(false);
});
