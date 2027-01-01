import type { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import { writeLayout } from './layout-transaction';

function database(failRollback = false) {
  const queries: string[] = [];
  const release = vi.fn();
  const client = {
    release,
    async query(sql: string) {
      queries.push(sql);
      if (failRollback && sql === 'ROLLBACK') throw new Error('rollback failed');
    },
  };
  return { db: { connect: async () => client } as unknown as Pool, release, queries };
}

it('leaves cached forecasts alone on an unchanged import', async () => {
  const { db, queries } = database();
  await writeLayout(db, 'site', async () => ({ value: null, invalidate: false }));
  expect(queries).toEqual(['BEGIN', 'COMMIT']);
});

it('invalidates calendar routes and forecasts before committing a move', async () => {
  const { db, queries } = database();
  await writeLayout(db, 'site', async () => ({ value: null, invalidate: true, locationChanged: true }));
  expect(queries).toEqual([
    'BEGIN', expect.stringContaining('SiteCalendarSubscription'), expect.stringContaining('SolarForecastCache'), 'COMMIT',
  ]);
});

it.each([true, false])('preserves the write error when rollback failure is %s', async fails => {
  const { db, release } = database(fails);
  const error = new Error('layout failed');
  await expect(writeLayout(db, 'site', async () => { throw error; })).rejects.toBe(error);
  expect(release).toHaveBeenCalledExactlyOnceWith(fails);
});
