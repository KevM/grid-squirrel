import type { Pool } from 'pg';
import { pool } from '@/lib/db';
import type { ForecastSite } from './forecast-batch';
import { acquireRefreshLease, releaseRefreshLease, REFRESH_LEASE_SECONDS } from './forecast-lease';
import { listDueSites, touchForecastDemand } from './forecast-demand';
import { toNullableDate } from './forecast-dates';
import {
  type RawCacheRow,
  type SolarForecastCacheRow,
  type ForecastCachePayload,
  mapCacheRow,
  serializeIntervals,
} from './forecast-cache-row';

export interface UpsertSolarForecastCacheInput extends ForecastCachePayload {
  providerId?: string;
  /**
   * `SiteSolarLayout.updated_at` the forecast was computed from. The write is
   * skipped when the layout row has changed (or been removed) since.
   */
  layoutUpdatedAt: Date;
}

export interface SolarForecastCacheRead {
  cache: SolarForecastCacheRow;
  lastForecastRequestedAt: Date | null;
}

export class SolarForecastRepo {
  constructor(private readonly db: Pool = pool) {}

  async getCache(siteId: string): Promise<SolarForecastCacheRow | null> {
    const res = await this.db.query<RawCacheRow>(
      'SELECT * FROM "SolarForecastCache" WHERE site_id = $1',
      [siteId],
    );
    return res.rows[0] ? mapCacheRow(res.rows[0]) : null;
  }

  /**
   * Cache row plus the layout's demand timestamp in one round trip. Returns
   * null when there is no cache row.
   */
  async getCacheWithDemand(siteId: string): Promise<SolarForecastCacheRead | null> {
    const res = await this.db.query<RawCacheRow & { last_forecast_requested_at: Date | string | null }>(
      `SELECT c.*, l.last_forecast_requested_at
       FROM "SolarForecastCache" c
       LEFT JOIN "SiteSolarLayout" l ON l.site_id = c.site_id
       WHERE c.site_id = $1`,
      [siteId],
    );
    const row = res.rows[0];
    return row
      ? { cache: mapCacheRow(row), lastForecastRequestedAt: toNullableDate(row.last_forecast_requested_at) }
      : null;
  }

  async acquireRefreshLease(
    siteId: string,
    owner: string,
    leaseSeconds = REFRESH_LEASE_SECONDS,
    now: Date = new Date(),
  ): Promise<boolean> {
    return acquireRefreshLease(this.db, siteId, owner, leaseSeconds, now);
  }

  async releaseRefreshLease(siteId: string, owner: string): Promise<void> {
    return releaseRefreshLease(this.db, siteId, owner);
  }

  /**
   * Writes the cache only while the layout row still has the `updated_at` the
   * forecast was computed from. Layout writes delete the cache row and bump
   * `updated_at`, so a refresh that started before the change is a no-op
   * (returns null) instead of resurrecting a stale forecast. `FOR SHARE` holds the
   * layout row until commit so a concurrent layout write waits for this insert
   * and then deletes it. Compared at
   * millisecond precision because JS dates drop Postgres microseconds.
   */
  async upsertCache(input: UpsertSolarForecastCacheInput): Promise<SolarForecastCacheRow | null> {
    const res = await this.db.query<RawCacheRow>(
      `INSERT INTO "SolarForecastCache" (
         site_id, provider_id, fingerprint, cache_revision,
         fetched_at, coverage_start, coverage_end, ac_clip_kw,
         raw_intervals, corrected_intervals, correction_summary,
         corrected_at, actuals_through, refresh_in_flight_until, refresh_owner, updated_at
       )
       SELECT
         $1, $2, $3, $4,
         $5, $6, $7, $8,
         $9::jsonb, $10::jsonb, $11::jsonb,
         $12, $13, NULL, NULL, now()
       FROM "SiteSolarLayout" l
       WHERE l.site_id = $1
         AND date_trunc('milliseconds', l.updated_at) = date_trunc('milliseconds', $14::timestamptz)
       FOR SHARE OF l
       ON CONFLICT (site_id) DO UPDATE SET
         provider_id = EXCLUDED.provider_id,
         fingerprint = EXCLUDED.fingerprint,
         cache_revision = EXCLUDED.cache_revision,
         fetched_at = EXCLUDED.fetched_at,
         coverage_start = EXCLUDED.coverage_start,
         coverage_end = EXCLUDED.coverage_end,
         ac_clip_kw = EXCLUDED.ac_clip_kw,
         raw_intervals = EXCLUDED.raw_intervals,
         corrected_intervals = EXCLUDED.corrected_intervals,
         correction_summary = EXCLUDED.correction_summary,
         corrected_at = EXCLUDED.corrected_at,
         actuals_through = EXCLUDED.actuals_through,
         refresh_in_flight_until = NULL,
         refresh_owner = NULL,
         updated_at = now()
       RETURNING *`,
      [
        input.siteId,
        input.providerId ?? 'open-meteo',
        input.fingerprint,
        input.cacheRevision,
        input.fetchedAt,
        input.coverageStart,
        input.coverageEnd,
        input.acClipKw,
        JSON.stringify(serializeIntervals(input.rawIntervals)),
        JSON.stringify(serializeIntervals(input.correctedIntervals)),
        JSON.stringify(input.correctionSummary),
        input.correctedAt,
        input.actualsThrough,
        input.layoutUpdatedAt,
      ],
    );
    return res.rows[0] ? mapCacheRow(res.rows[0]) : null;
  }

  async touchForecastDemand(siteId: string, now: Date = new Date()): Promise<void> {
    return touchForecastDemand(this.db, siteId, now);
  }

  async listDueSites(now: Date = new Date(), limit = 10): Promise<ForecastSite[]> {
    return listDueSites(this.db, now, limit);
  }
}
