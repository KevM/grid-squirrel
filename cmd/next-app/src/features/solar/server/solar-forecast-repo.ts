import type { Pool } from 'pg';
import { pool } from '@/lib/db';
import type { SolarForecastIntervalDTO } from '../contracts/forecast';
import { toNullableDate } from './forecast-dates';
import {
  type RawCacheRow,
  type SolarForecastCacheRow,
  type SolarForecastCorrectionSummary,
  mapCacheRow,
  serializeIntervals,
} from './forecast-cache-row';

export interface UpsertSolarForecastCacheInput {
  siteId: string;
  providerId?: string;
  fingerprint: string;
  cacheRevision: string;
  fetchedAt: Date;
  coverageStart: Date;
  coverageEnd: Date;
  acClipKw: number | null;
  rawIntervals: SolarForecastIntervalDTO[];
  correctedIntervals: SolarForecastIntervalDTO[];
  correctionSummary: SolarForecastCorrectionSummary;
  correctedAt: Date;
  actualsThrough: Date | null;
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
    leaseSeconds = 30,
    now: Date = new Date(),
  ): Promise<boolean> {
    const leaseUntil = new Date(now.getTime() + leaseSeconds * 1000);
    const updated = await this.db.query<{ site_id: string }>(
      `UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = $3,
           refresh_owner = $2,
           updated_at = $4
       WHERE site_id = $1
         AND (refresh_in_flight_until IS NULL OR refresh_in_flight_until < $4 OR refresh_owner = $2)
       RETURNING site_id`,
      [siteId, owner, leaseUntil, now],
    );
    if (updated.rowCount && updated.rowCount > 0) {
      return true;
    }
    const existing = await this.db.query<{ site_id: string }>(
      'SELECT site_id FROM "SolarForecastCache" WHERE site_id = $1',
      [siteId],
    );
    if (existing.rowCount !== 0) {
      return false;
    }
    // No cache row yet (first forecast): lease on its own row so instances
    // racing for the first fetch get exactly one winner.
    const firstFetch = await this.db.query<{ site_id: string }>(
      `INSERT INTO "SolarForecastRefreshLease" AS lease (site_id, owner, lease_until)
       VALUES ($1, $2, $3)
       ON CONFLICT (site_id) DO UPDATE SET owner = EXCLUDED.owner, lease_until = EXCLUDED.lease_until
       WHERE lease.lease_until < $4 OR lease.owner = EXCLUDED.owner
       RETURNING site_id`,
      [siteId, owner, leaseUntil, now],
    );
    return (firstFetch.rowCount ?? 0) > 0;
  }

  async releaseRefreshLease(siteId: string, owner: string): Promise<void> {
    await this.db.query(
      `UPDATE "SolarForecastCache"
       SET refresh_in_flight_until = NULL,
           refresh_owner = NULL,
           updated_at = now()
       WHERE site_id = $1 AND refresh_owner = $2`,
      [siteId, owner],
    );
    await this.db.query(
      'DELETE FROM "SolarForecastRefreshLease" WHERE site_id = $1 AND owner = $2',
      [siteId, owner],
    );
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
    const minBefore = new Date(now.getTime() - 3_600_000);
    await this.db.query(
      `UPDATE "SiteSolarLayout"
       SET last_forecast_requested_at = $2
       WHERE site_id = $1
         AND (last_forecast_requested_at IS NULL OR last_forecast_requested_at < $3)`,
      [siteId, now, minBefore],
    );
  }

  async listDueSiteIds(now: Date = new Date(), limit = 10): Promise<string[]> {
    const staleBefore = new Date(now.getTime() - 6 * 3_600_000);
    const coverageMinEnd = new Date(now.getTime() + 24 * 3_600_000);
    const demandSince = new Date(now.getTime() - 7 * 86_400_000);
    const res = await this.db.query<{ site_id: string }>(
      `SELECT l.site_id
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
       ORDER BY c.fetched_at ASC NULLS FIRST, l.site_id ASC
       LIMIT $5`,
      [staleBefore, coverageMinEnd, now, demandSince, limit],
    );
    return res.rows.map(r => r.site_id);
  }
}
