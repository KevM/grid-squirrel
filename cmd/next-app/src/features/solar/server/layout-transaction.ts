import { mapRow, type RawSolarLayoutRow } from './layout-row';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from '@/lib/pg-transaction';

/** Hold the layout lock until all dependent cache changes have committed. */
export async function writeLayout<T>(
  db: Pool,
  siteId: string,
  write: (client: PoolClient) => Promise<{ value: T; invalidate: boolean; locationChanged?: boolean }>,
): Promise<T> {
  return withTransaction(db, async client => {
    const { value, invalidate, locationChanged } = await write(client);
    if (invalidate) {
      if (locationChanged) {
        // A moved home changes drive distances even with an unchanged calendar ETag.
        // Invalidate in the save transaction in case the follow-up sync never arrives.
        await client.query(`UPDATE "SiteCalendarSubscription"
          SET last_parsed_at = NULL, last_status = 'pending', updated_at = clock_timestamp()
          WHERE site_id = $1`, [siteId]);
      }
      await client.query('DELETE FROM "SolarForecastCache" WHERE site_id = $1', [siteId]);
    }
    return value;
  });
}

// Concurrent first writes must converge on a single row, including a race
// between phone setup and an explicit location change.
export async function lockLayout(client: PoolClient, siteId: string) {
  const inserted = await client.query<RawSolarLayoutRow>(
    `INSERT INTO "SiteSolarLayout" (site_id, status) VALUES ($1, 'pending')
     ON CONFLICT (site_id) DO NOTHING RETURNING *`, [siteId],
  );
  if (inserted.rows[0]) return mapRow(inserted.rows[0]);
  const locked = await client.query<RawSolarLayoutRow>(
    'SELECT * FROM "SiteSolarLayout" WHERE site_id = $1 FOR UPDATE', [siteId],
  );
  return mapRow(locked.rows[0]);
}
