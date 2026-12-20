import { expect, it, vi } from 'vitest';
import { retryArchiveErasure } from './retry-archive-erasure';

const loaded = vi.hoisted(() => vi.fn());
vi.mock('./bootstrap-env', () => {
  loaded();
  return {};
});

it('loads operator configuration only when requested for one valid case, before the retry', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  const retry = vi.fn(async () => 'verified' as const);
  for (const args of [['--load-operator-env'], ['--load-operator-env', '--retry', 'invalid'],
    ['--load-operator-env', '--retry', id, id]]) {
    expect(await retryArchiveErasure(args, retry)).toBe('invalid');
  }
  expect(retry).not.toHaveBeenCalled();
  expect(await retryArchiveErasure(['--retry', id], retry)).toBe('verified');
  expect(loaded).not.toHaveBeenCalled();
  retry.mockClear();
  expect(await retryArchiveErasure(['--load-operator-env', '--retry', id], retry)).toBe('verified');
  expect(loaded).toHaveBeenCalledTimes(1);
  expect(loaded.mock.invocationCallOrder[0]).toBeLessThan(retry.mock.invocationCallOrder[0]);
  expect(retry).toHaveBeenCalledExactlyOnceWith(id);
});
