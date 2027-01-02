import { expect, it } from 'vitest';
import { dayRanges } from './day-window';

it('splits overnight slots without adding an empty midnight segment', () => {
  expect(dayRanges(41, 5, 48, 'empty')).toEqual([[41, 48], [0, 5]]);
  expect(dayRanges(41, 0, 48, 'empty')).toEqual([[41, 48]]);
  expect(dayRanges(41, 48, 48, 'empty')).toEqual([[41, 48]]);
});

it('keeps equal boundaries distinct from explicit 24:00 for Tesla validation', () => {
  expect(dayRanges(0, 0, 1440, 'empty')).toEqual([]);
  expect(dayRanges(0, 0, 1440, 'full')).toEqual([[0, 1440]]);
  expect(dayRanges(0, 1440, 1440, 'empty')).toEqual([[0, 1440]]);
  expect(dayRanges(75, 75, 1440, 'full')).toEqual([[75, 1440], [0, 75]]);
});
