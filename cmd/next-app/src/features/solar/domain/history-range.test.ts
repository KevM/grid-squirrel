import { expect, it } from 'vitest';
import { daysBetween, historyRange, isCoarseCheckpointCrossed, storedThrough } from './history-range';

it('limits a slice to the installation day and the walk to 365 calendar days', () => {
  const range = historyRange('2024-03-02', '2024-02-29');
  expect(range.sliceStart('2024-03-02')).toBe('2024-02-29');
  expect(range.archiveTarget('2024-02-29', null)).toBeNull();
  expect(range.oneYearBound).toBe('2023-03-03');
  expect(historyRange('2024-03-02', null).bound).toBe(range.oneYearBound);
  expect(daysBetween('2024-03-09', '2024-03-12')).toBe(3);
});

it('stops at the initial checkpoint without coordinates', () => {
  const range = historyRange('2025-04-01', null);
  expect(range.archiveTarget('2025-03-29', null)).toBe('2025-01-01');
  expect(range.archiveTarget('2025-01-01', null)).toBeNull();
});

it('assesses a crossed checkpoint once unless the bound is reached', () => {
  expect(isCoarseCheckpointCrossed(59, 61, false)).toBe(true);
  expect(isCoarseCheckpointCrossed(60, 61, false)).toBe(false);
  expect(isCoarseCheckpointCrossed(60, 61, true)).toBe(true);
});

it('stops at the newest gap and ignores unsafe advances', () => {
  const advance = (...days: string[]) => storedThrough(
    '2025-01-01', '2025-02-01', days.map(day => ({ end: new Date(day) })),
    date => date.toISOString().slice(0, 10),
  );
  expect(advance()).toBe('2025-01-01');
  expect(advance('2025-01-19', '2025-01-03')).toBe('2025-01-19');
  expect(advance('2024-12-31')).toBe('2025-02-01');
  expect(advance('2025-02-02')).toBe('2025-02-01');
});
