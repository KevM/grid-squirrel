import { expect, it, vi } from 'vitest';
import { memoisedApi } from './memoised-api';

it('shares in-flight lookups within one request and keeps dates, zones and requests separate', async () => {
  const client = {
    ratesEffectiveOn: vi.fn(async () => []),
    rateByLabel: vi.fn(async () => null),
    defaultRates: vi.fn(async () => []),
    utilityNames: vi.fn(async () => []),
  };
  const first = memoisedApi(client);
  const second = memoisedApi(client);
  const lookup = first.ratesEffectiveOn('A', '2026-01-01', 'UTC');
  expect(first.ratesEffectiveOn('A', '2026-01-01', 'UTC')).toBe(lookup);
  expect(first.rateByLabel('a')).toBe(first.rateByLabel('a'));
  await Promise.all([
    lookup,
    first.ratesEffectiveOn('A', '2026-01-02', 'UTC'),
    first.ratesEffectiveOn('A', '2026-01-01', 'America/Chicago'),
    first.ratesEffectiveOn('B', '2026-01-01', 'UTC'),
    second.ratesEffectiveOn('A', '2026-01-01', 'UTC'),
    first.rateByLabel('a'),
    first.rateByLabel('b'),
    second.rateByLabel('a'),
  ]);
  expect(client.ratesEffectiveOn).toHaveBeenCalledTimes(5);
  expect(client.rateByLabel).toHaveBeenCalledTimes(3);
});
