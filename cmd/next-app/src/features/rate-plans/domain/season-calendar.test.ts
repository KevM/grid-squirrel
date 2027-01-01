import { expect, it } from 'vitest';
import { dayOfYear366, MONTH_MAX_DAYS } from './season-calendar';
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
