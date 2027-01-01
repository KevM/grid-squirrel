import { expect, it } from 'vitest';
import { clipPeriod, spansOverlap } from './period-dates';

const february = { effectiveFrom: '2024-02-01', effectiveTo: '2024-02-29' };

it('preserves a single shared day when restoring across a boundary', () => {
  expect(clipPeriod(february, '2024-02-29', null)).toEqual({
    effectiveFrom: '2024-02-29', effectiveTo: '2024-02-29',
  });
  expect(clipPeriod(february, '2024-03-01', null)).toBeNull();
});

it('keeps an open end only when neither side limits it', () => {
  const ongoing = { effectiveFrom: '2024-01-01', effectiveTo: null };
  expect(clipPeriod(ongoing, february.effectiveFrom, february.effectiveTo)).toEqual(february);
  expect(clipPeriod(ongoing, '2024-04-01', null)).toEqual({ effectiveFrom: '2024-04-01', effectiveTo: null });
});

it('agrees with the overlap check on either side of a saved interval', () => {
  for (const date of ['2024-01-31', '2024-02-01', '2024-02-29', '2024-03-01']) {
    expect(clipPeriod(february, date, date) !== null)
      .toBe(spansOverlap(date, date, february.effectiveFrom, february.effectiveTo));
  }
});
