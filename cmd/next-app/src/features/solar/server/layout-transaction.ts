import type { Pool, PoolClient } from 'pg';
import { tryRollback } from '@/lib/pg-transaction';

/** Hold the layout lock until all dependent cache changes have committed. */
export async function writeLayout<T>(
  db: Pool,
  siteId: string,
  write: (client: PoolClient) => Promise<{ value: T; invalidate: boolean; locationChanged?: boolean }>,
): Promise<T> {
  const client = await db.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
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
    await client.query('COMMIT');
    return value;
  } catch (error) {
    discard = !await tryRollback(client);
    throw error;
  } finally {
    client.release(discard);
  }
}
