import { expect, it } from 'vitest';
import { dayOfYear366, MONTH_MAX_DAYS, seasonContains, seasonDayIndexes } from './season-calendar';
import { roundRate } from './rate-precision';

it('assigns all 366 tariff days consecutive indexes with a slot for leap day', () => {
  const days = MONTH_MAX_DAYS.flatMap((count, month) =>
    Array.from({ length: count }, (_, day) => dayOfYear366(month + 1, day + 1)));
  expect(days).toEqual(Array.from({ length: 366 }, (_, index) => index));
  expect(dayOfYear366(2, 29)).toBe(59);
  expect(dayOfYear366(3, 1)).toBe(60);
});

it('normalizes sub-precision credits to positive zero without losing the fifth decimal', () => {
  expect(roundRate(-0.000001)).toBe(0);
  expect(roundRate(0.123456)).toBe(0.12346);
  expect(roundRate(-0.123456)).toBe(-0.12346);
});

it.each([
  { fromMonth: 2, toMonth: 2 },
  { fromMonth: 11, toMonth: 3 },
  { fromMonth: 9, fromDay: 11, toMonth: 9, toDay: 7 },
  { fromMonth: 2, fromDay: 29, toMonth: 2, toDay: 29 },
  { fromMonth: 1, toMonth: 12 },
])('keeps billing and coverage checks aligned for %o', season => {
  const indexes = [...seasonDayIndexes(season)];
  const matches = MONTH_MAX_DAYS.flatMap((count, m) =>
    Array.from({ length: count }, (_, d) => d + 1)
      .filter(day => seasonContains(m + 1, day, season))
      .map(day => dayOfYear366(m + 1, day)));
  expect(indexes.sort((a, b) => a - b)).toEqual(matches);
});
