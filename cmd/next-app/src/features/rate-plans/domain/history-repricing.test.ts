import { expect, it } from 'vitest';
import { expandRepricingRange } from './history-repricing';

it('includes leap day when it falls in the gap before the next plan', () => {
  expect(expandRepricingRange('2024-02-01', '2024-02-28', '2024-02-01', '2024-03-01')).toEqual({
    fromDate: '2015-01-01', toDate: '2024-02-29', recalculatesFromHistoryStart: true,
  });
});

it('keeps later edits local but leaves the last plan open indefinitely', () => {
  expect(expandRepricingRange('2024-02-01', '2024-02-28', '2024-01-01', null)).toEqual({
    fromDate: '2024-02-01', toDate: null, recalculatesFromHistoryStart: false,
  });
});
