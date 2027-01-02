import { expect, it } from 'vitest';
import { affectedHistory } from './affected-history';

it('includes estimates before and after the edited period without changing the request', () => {
  const edit = { fromDate: '2025-03-01', toDate: '2025-04-01' };
  const changes = [{ from: '2025-04-02', to: '2025-05-01' }, { from: '2025-01-01', to: '2025-02-28' }];
  expect(affectedHistory(changes, edit)).toEqual({ fromDate: '2025-01-01', toDate: '2025-05-01' });
  expect(affectedHistory([], edit)).toEqual({ fromDate: '2025-03-01', toDate: '2025-04-01' });
});

it('keeps an open end regardless of the order of changes', () => {
  const changes = [{ from: '2025-03-01', to: null }, { from: '2025-01-01', to: '2025-02-28' }];
  expect(affectedHistory(changes)).toEqual({ fromDate: '2025-01-01', toDate: null });
  expect(affectedHistory(changes.reverse())).toEqual({ fromDate: '2025-01-01', toDate: null });
});
