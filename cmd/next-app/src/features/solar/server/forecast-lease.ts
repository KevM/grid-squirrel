import type { Pool } from 'pg';

export const REFRESH_LEASE_SECONDS = 30;

// Both branches see the same snapshot. A busy cache row must never let
// another worker claim the first-fetch lease instead.
export async function acquireRefreshLease(db: Pool, siteId: string, owner: string, leaseSeconds: number, now: Date) {
  const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);
  const result = await db.query(
    `WITH cached AS (
       UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = $3, refresh_owner = $2, updated_at = $4
       WHERE site_id = $1
         AND (refresh_in_flight_until IS NULL OR refresh_in_flight_until < $4 OR refresh_owner = $2)
       RETURNING site_id
     ), first_fetch AS (
       INSERT INTO "SolarForecastRefreshLease" AS lease (site_id, owner, lease_until)
       SELECT $1, $2, $3 WHERE NOT EXISTS (SELECT 1 FROM "SolarForecastCache" WHERE site_id = $1)
       ON CONFLICT (site_id) DO UPDATE SET owner = EXCLUDED.owner, lease_until = EXCLUDED.lease_until
       WHERE lease.lease_until < $4 OR lease.owner = EXCLUDED.owner
       RETURNING site_id
     )
     SELECT site_id FROM cached UNION ALL SELECT site_id FROM first_fetch`,
    [siteId, owner, leaseUntil, now],
  );
  return result.rows.length > 0;
}

export async function releaseRefreshLease(db: Pool, siteId: string, owner: string) {
  await db.query(
    `WITH released AS (
       UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = NULL, refresh_owner = NULL, updated_at = now()
       WHERE site_id = $1 AND refresh_owner = $2
     )
     DELETE FROM "SolarForecastRefreshLease" WHERE site_id = $1 AND owner = $2`,
    [siteId, owner],
  );
}
