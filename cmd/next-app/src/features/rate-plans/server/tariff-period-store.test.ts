import { expect, it, vi } from 'vitest';
import { applySpanMutationPlan, loadExistingSpans } from './tariff-period-store';

it.each([
  ['actual', 'TariffEffectivePeriod'],
  ['reference', 'TariffReferencePeriod'],
] as const)('round trips owner metadata through the %s period table', async (scope, table) => {
  const query = vi.fn()
    .mockResolvedValueOnce({ rows: [{ id: '9', tariff_id: '3', source: 'estimated',
      effective_from: '2026-01-01', effective_to: null, updated_by_user_id: 'owner',
      selection_id: '27', choice_kind: 'owner' }] })
    .mockResolvedValueOnce({ rows: [] })
    .mockResolvedValueOnce({ rows: [{ id: '10' }] });
  const spans = await loadExistingSpans({ query }, 'home', scope);
  expect(spans[0]).toMatchObject({ id: 9, tariffId: 3, selectionId: 27, choiceKind: 'owner' });
  const result = await applySpanMutationPlan({ query }, 'home', { deleteIds: [9], inserts: spans }, scope);
  for (const [sql] of query.mock.calls) expect(sql).toContain(`"${table}"`);
  expect(query.mock.calls[1][1]).toEqual(['home', [9]]);
  expect(query.mock.calls[2][1]).toEqual(['home', 3, '2026-01-01', null, 'estimated', 'owner', 27]);
  expect(result).toEqual([{ id: 10, tariffId: 3, source: 'estimated' }]);
});
