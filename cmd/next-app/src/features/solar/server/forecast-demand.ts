import type { Pool } from 'pg';
import type { ForecastSite } from './forecast-batch';
import { MAXIMUM_USABLE_AGE_MS } from '../domain/forecast-freshness';

export function demandCutoff(now: Date) {
  return new Date(now.getTime() - 3_600_000);
}

export async function touchForecastDemand(db: Pool, siteId: string, now: Date = new Date()): Promise<void> {
  const minBefore = demandCutoff(now);
  await db.query(
    `UPDATE "SiteSolarLayout"
     SET last_forecast_requested_at = $2
     WHERE site_id = $1
       AND (last_forecast_requested_at IS NULL OR last_forecast_requested_at < $3)`,
    [siteId, now, minBefore],
  );
}

export async function listDueSites(db: Pool, now: Date = new Date(), limit = 10): Promise<ForecastSite[]> {
  const staleBefore = new Date(now.getTime() - MAXIMUM_USABLE_AGE_MS);
  const coverageMinEnd = new Date(now.getTime() + 24 * 3_600_000);
  const demandSince = new Date(now.getTime() - 7 * 86_400_000);
  const res = await db.query<ForecastSite>(
    `SELECT l.site_id AS id, s.timezone
     FROM "SiteSolarLayout" l
     JOIN "Site" s ON s.id = l.site_id
     JOIN "User" u ON u.id = COALESCE(s.tesla_connection_user_id, s.user_id)
     LEFT JOIN "SolarForecastCache" c ON c.site_id = l.site_id
     WHERE u.is_active = true
       AND l.last_forecast_requested_at >= $4
       AND l.latitude IS NOT NULL
       AND l.longitude IS NOT NULL
       AND (
         (
           l.manual_layout IS NOT NULL
           AND jsonb_typeof(l.manual_layout->'systems') = 'array'
           AND jsonb_array_length(l.manual_layout->'systems') > 0
         )
         OR (
           l.status = 'detected'
           AND l.result IS NOT NULL
           AND l.result->>'status' = 'detected'
           AND l.result->>'confidence' IN ('high', 'medium')
           AND jsonb_typeof(l.result->'planes') = 'array'
           AND jsonb_array_length(l.result->'planes') > 0
         )
       )
       AND (
         c.site_id IS NULL
         OR c.fetched_at < $1
         OR c.coverage_end < $2
       )
       AND (c.refresh_in_flight_until IS NULL OR c.refresh_in_flight_until < $3)
       AND (c.site_id IS NOT NULL OR NOT EXISTS (
           SELECT 1 FROM "SolarForecastRefreshLease" lease
           WHERE lease.site_id = l.site_id AND lease.lease_until >= $3
         ))
     ORDER BY c.fetched_at ASC NULLS FIRST, l.site_id ASC
     LIMIT $5`,
    [staleBefore, coverageMinEnd, now, demandSince, limit],
  );
  return res.rows;
}
