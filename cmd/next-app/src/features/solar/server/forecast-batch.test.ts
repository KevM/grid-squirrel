import { expect, it, vi } from 'vitest';
import { runForecastBatch } from './forecast-batch';

const due = [
  { id: 'z', timezone: 'America/Chicago' },
  { id: 'a', timezone: 'Europe/London' },
  { id: 'b', timezone: 'UTC' },
];

it('refreshes in query order and stops on provider deferral', async () => {
  const refresh = vi.fn().mockResolvedValueOnce({ status: 'ready' }).mockResolvedValueOnce({ status: 'none' });
  const isDeferred = vi.fn().mockResolvedValue(true);
  const result = await runForecastBatch({ maxTimeMs: 40000, loadDue: async () => due, refresh, isDeferred });
  expect(refresh.mock.calls).toEqual([[due[0]], [due[1]]]);
  expect(isDeferred).toHaveBeenCalledTimes(1);
  expect(result).toEqual({
    checked: 2, refreshed: 1, stopped: 'deferred',
    sites: [{ siteId: 'z', status: 'ready' }, { siteId: 'a', status: 'none' }],
  });
});

it('counts time spent loading due sites against the budget', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(100);
  const refresh = vi.fn();
  try {
    const result = await runForecastBatch({
      maxTimeMs: 10, refresh, isDeferred: vi.fn(),
      loadDue: async () => { clock.mockReturnValue(110); return due; },
    });
    expect(result).toEqual({ checked: 0, refreshed: 0, stopped: 'budget', sites: [] });
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    clock.mockRestore();
  }
});
