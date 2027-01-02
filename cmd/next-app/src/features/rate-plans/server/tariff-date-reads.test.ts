import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { resolveTariffIdsForDates, resolveTariffsForDates, tariffsByDate } from './tariff-date-reads';

describe('resolveTariffIdsForDates', () => {
  const periods = [
    { id: 1, tariff_id: 7, effective_from: '2026-01-01', effective_to: '2026-06-01' },
    { id: 2, tariff_id: 8, effective_from: '2026-07-01', effective_to: null },
  ];

  it('ignores the fallback plan when effective periods exist, using the gap policy', async () => {
    const query = vi.fn(async () => ({ rows: periods }));
    const client = { query } as unknown as Pick<PoolClient, 'query'>;

    const ids = await resolveTariffIdsForDates(
      client, 'site-1', ['2026-05-31', '2026-06-15', '2026-07-01'], { tariffId: 9 },
    );

    expect([...ids]).toEqual([['2026-05-31', 7], ['2026-06-15', 7], ['2026-07-01', 8]]);
  });

  it('uses the fallback plan only when the site has no effective periods', async () => {
    const query = vi.fn(async () => ({ rows: [] }));
    const client = { query } as unknown as Pick<PoolClient, 'query'>;

    const ids = await resolveTariffIdsForDates(client, 'site-1', ['2026-06-15'], { tariffId: 9 });

    expect([...ids]).toEqual([['2026-06-15', 9]]);
    expect(query).toHaveBeenCalledTimes(1);
  });
});

it('skips database work for empty dates or versions already held by a projection', async () => {
  const query = vi.fn();
  const client = { query } as unknown as Pick<PoolClient, 'query'>;
  expect(await resolveTariffsForDates(client, 'site', [])).toEqual(new Map());
  const tariff = { id: 1, site_id: 'site', name: 'Night', updated: new Date() };
  const selections = new Map([['2026-01-01', 1], ['2026-01-02', undefined]]);
  const byDate = await tariffsByDate(client, selections, [tariff]);
  expect(byDate.get('2026-01-01')?.[0]).toBe(tariff);
  expect(byDate.get('2026-01-02')).toEqual([]);
  expect(query).not.toHaveBeenCalled();
});
