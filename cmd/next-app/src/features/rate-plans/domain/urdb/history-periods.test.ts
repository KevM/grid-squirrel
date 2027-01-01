import { expect, it } from 'vitest';
import { parseHistoryPeriods } from './history-periods';

const period = { label: 'A', from: '2024-02-29', to: '2024-03-01' };

it('allows consecutive ranges and normalizes an omitted manual sell rate', () => {
  const next = { label: 'B', from: '2024-03-02', to: null, fixed: { name: 'Flat', buyRate: 0.18 } };
  expect(parseHistoryPeriods({ periods: [period, next] })).toEqual([
    period, { ...next, fixed: { ...next.fixed, sellRate: 0 } },
  ]);
});

it.each(['2023-02-29', '0202-02-01', '2024-3-01', '2024-03-01T00:00:00Z'])('rejects invalid or incomplete dates (%s)', from => {
  expect(parseHistoryPeriods({ periods: [{ ...period, from }] })).toBe('Choose a valid rate plan and dates.');
});

it('rejects overlapping ranges and periods following an open selection', () => {
  for (const to of [period.to, null]) {
    expect(parseHistoryPeriods({ periods: [{ ...period, to }, { ...period, from: period.to }] }))
      .toBe('Rate plan dates can’t overlap.');
  }
});

it('does not allow clients to combine public and manual comparison prices', () => {
  expect(parseHistoryPeriods({ periods: [{ ...period, fixed: { label: 'B', buyRate: 0.01 } }] }))
    .toBe('Invalid request body.');
});
