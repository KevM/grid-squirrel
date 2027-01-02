import type { TimePeriodWindowInput } from '../contracts/tariff-contract';

export const MINUTES_PER_DAY = 1440;
type Range = [start: number, end: number];

/** Split a cyclic day into half-open ranges, in source order. Units may be minutes or billing slots. */
export function dayRanges(start: number, end: number, size: number, equal: 'empty' | 'full'): Range[] {
  if (start === end && equal === 'empty') return [];
  if (start < end) return [[start, end]];
  return end === 0 ? [[start, size]] : [[start, size], [0, end]];
}

export function minuteRanges(window: TimePeriodWindowInput, equal: 'empty' | 'full'): Range[] {
  return dayRanges(window.fromHour * 60 + window.fromMinute, window.toHour * 60 + window.toMinute,
    MINUTES_PER_DAY, equal);
}
