import { expect, it, vi } from 'vitest';
import { loadRetryRecords, matchesVerification } from './selection-retry-records';

const verification = {
  selection_id: 8, tariff_id: 4, tariff_content_hash: 'recorded',
  effective_from: '2026-01-01', effective_to: null, verified_by_user_id: 'owner',
};

it('loads every verification in one query and matches by selection instead of result order', async () => {
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ id: 9 }, { id: 8 }, { id: 7 }] })
    .mockResolvedValueOnce({ rows: [verification, { ...verification, selection_id: 9, tariff_id: 5 }] });
  const records = await loadRetryRecords({ query }, 'home', 'actual', [7, 8, 9]);
  expect(query).toHaveBeenCalledTimes(2);
  expect(query.mock.calls[0][1]).toEqual(['home', 'actual', [7, 8, 9]]);
  expect(query.mock.calls[1][1]).toEqual([[7, 8, 9]]);
  expect(records?.verificationById.get(7)).toBeUndefined();
  expect(records?.verificationById.get(8)?.tariff_id).toBe(4);
  expect(records?.verificationById.get(9)?.tariff_id).toBe(5);
});

it('rejects missing selections before reading verifications', async () => {
  const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: 8 }] });
  expect(await loadRetryRecords({ query }, 'home', 'reference', [8, 9])).toBeNull();
  expect(query).toHaveBeenCalledTimes(1);
});

it('requires the exact verification or its absence according to the submitted review', () => {
  const matches = (row: typeof verification | undefined, required = true) =>
    matchesVerification(row, required, 'owner', 4, 'recorded', { effectiveFrom: '2026-01-01', effectiveTo: null });
  expect(matches(verification)).toBe(true);
  expect(matches(undefined)).toBe(false);
  expect(matches(verification, false)).toBe(false);
  expect(matches(undefined, false)).toBe(true);
  expect(matches({ ...verification, verified_by_user_id: 'other' })).toBe(false);
  expect(matches({ ...verification, tariff_id: 5 })).toBe(false);
  expect(matches({ ...verification, tariff_content_hash: 'changed' })).toBe(false);
  expect(matches({ ...verification, effective_from: '2026-01-02' })).toBe(false);
  expect(matchesVerification(verification, true, 'owner', 4, 'recorded', {
    effectiveFrom: '2026-01-01', effectiveTo: '2026-12-31',
  })).toBe(false);
});
