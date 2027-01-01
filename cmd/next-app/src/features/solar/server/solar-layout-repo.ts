import type { Pool, PoolClient, QueryResult } from 'pg';
import { pool } from '@/lib/db';
import type {
  DetectedSolarLayoutDTO, SolarLayoutDetectOutput, SiteSolarLayoutRow, LocationSource,
  SolarLayoutRowStatus, ManualSolarLayout,
} from '../contracts/layout';
import { isUsableDetectedResult } from '../domain/effective-layout';
import {
  CURRENT_SOLAR_DETECTOR_VERSION, roundCoord, validateCoordinates, validateLocationSource,
  validateManualSolarLayout, type SolarSetupUpload,
} from '../domain/layout-validation';

interface RawSolarLayoutRow {
  site_id: string;
  latitude: string | number | null;
  longitude: string | number | null;
  location_source: LocationSource | null;
  location_set_at: Date | string | null;
  result: DetectedSolarLayoutDTO | null;
  status: SolarLayoutRowStatus;
  detected_at: Date | string | null;
  attempted_at: Date | string | null;
  detector_version: number | null;
  result_latitude: string | number | null;
  result_longitude: string | number | null;
  result_location_source: LocationSource | null;
  manual_layout: ManualSolarLayout | null;
  manual_set_at: Date | string | null;
  reveal_owed: boolean;
  last_forecast_requested_at?: Date | string | null;
  updated_at: Date | string;
}

function toNullableNum(value: string | number | null): number | null {
  if (value === null || value === undefined) return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function mapRow(row: RawSolarLayoutRow): SiteSolarLayoutRow {
  return {
    siteId: row.site_id,
    latitude: toNullableNum(row.latitude),
    longitude: toNullableNum(row.longitude),
    locationSource: row.location_source ?? null,
    locationSetAt: toNullableDate(row.location_set_at),
    result: row.result ?? null,
    status: row.status,
    detectedAt: toNullableDate(row.detected_at),
    attemptedAt: toNullableDate(row.attempted_at),
    detectorVersion: row.detector_version === null ? null : Number(row.detector_version),
    resultLatitude: toNullableNum(row.result_latitude),
    resultLongitude: toNullableNum(row.result_longitude),
    resultLocationSource: row.result_location_source ?? null,
    manualLayout: row.manual_layout ?? null,
    manualSetAt: toNullableDate(row.manual_set_at),
    revealOwed: Boolean(row.reveal_owed),
    lastForecastRequestedAt: toNullableDate(row.last_forecast_requested_at),
    updatedAt: toNullableDate(row.updated_at) ?? new Date(),
  };
}

/**
 * SQL form of `isUsableDetectedResult` over the stored row (old values inside an
 * UPDATE): detected, high or medium confidence, at least one plane.
 */
const STORED_RESULT_USABLE_SQL = `(
  status = 'detected'
  AND result IS NOT NULL
  AND result->>'status' = 'detected'
  AND result->>'confidence' IN ('high', 'medium')
  AND jsonb_typeof(result->'planes') = 'array'
  AND jsonb_array_length(result->'planes') > 0
)`;

export class SolarLayoutRepo {
  constructor(private readonly db: Pool = pool) {}

  /**
   * Runs a layout write and, when it changed a row, deletes that site's
   * `SolarForecastCache` row in the same transaction. The forecast read path
   * trusts a fresh cache row without re-reading the layout, so every write that
   * can change `computeForecastConfiguration` output must go through here.
   * The layout row stays locked until commit, so a concurrent guarded
   * `upsertCache` either committed first (and is deleted here) or sees the new
   * `updated_at` and writes nothing.
   */
  private async writeAndInvalidateForecast(
    siteId: string,
    write: (client: PoolClient) => Promise<QueryResult<RawSolarLayoutRow>>,
    options: { locationChanged?: boolean } = {},
  ): Promise<QueryResult<RawSolarLayoutRow>> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      const result = await write(client);
      if (result.rows[0]) {
        if (options.locationChanged) {
          // A moved home changes drive distances even with an unchanged calendar ETag.
          // Invalidate in the save transaction in case the follow-up sync never arrives.
          await client.query(`UPDATE "SiteCalendarSubscription"
            SET last_parsed_at = NULL, last_status = 'pending', updated_at = clock_timestamp()
            WHERE site_id = $1`, [siteId]);
        }
        await client.query('DELETE FROM "SolarForecastCache" WHERE site_id = $1', [siteId]);
      }
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async getBySiteId(siteId: string): Promise<SiteSolarLayoutRow | null> {
    const res = await this.db.query<RawSolarLayoutRow>(
      'SELECT * FROM "SiteSolarLayout" WHERE site_id = $1',
      [siteId],
    );
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async setLocation(
    siteId: string,
    location: { latitude: number; longitude: number; source: LocationSource },
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow> {
    const { latitude, longitude } = validateCoordinates(location.latitude, location.longitude);
    const source = validateLocationSource(location.source);
    const existing = await this.getBySiteId(siteId);
    const coordsChanged =
      !existing || existing.latitude !== latitude || existing.longitude !== longitude;

    if (!existing) {
      const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
        `INSERT INTO "SiteSolarLayout" (
           site_id, latitude, longitude, location_source, location_set_at, status, updated_at
         ) VALUES ($1, $2, $3, $4, $5, 'pending', $5)
         RETURNING *`,
        [siteId, latitude, longitude, source, now],
      ), { locationChanged: true });
      return mapRow(res.rows[0]);
    }

    if (coordsChanged) {
      const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
        `UPDATE "SiteSolarLayout"
         SET latitude = $2,
             longitude = $3,
             location_source = $4,
             location_set_at = $5,
             result = NULL,
             status = 'pending',
             detected_at = NULL,
             attempted_at = NULL,
             detector_version = NULL,
             result_latitude = NULL,
             result_longitude = NULL,
             result_location_source = NULL,
             reveal_owed = false,
             updated_at = $5
         WHERE site_id = $1
         RETURNING *`,
        [siteId, latitude, longitude, source, now],
      ), { locationChanged: true });
      return mapRow(res.rows[0]);
    }

    const res = await this.db.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET location_source = $2,
           location_set_at = $3,
           updated_at = $3
       WHERE site_id = $1
       RETURNING *`,
      [siteId, source, now],
    );
    // Same coordinates: only source/timestamp change, nothing the forecast
    // configuration reads, so the cached forecast stays valid.
    return mapRow(res.rows[0]);
  }

  async clearLocation(siteId: string, now: Date = new Date()): Promise<SiteSolarLayoutRow | null> {
    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET latitude = NULL,
           longitude = NULL,
           location_source = NULL,
           location_set_at = NULL,
           result = NULL,
           status = 'pending',
           detected_at = NULL,
           attempted_at = NULL,
           detector_version = NULL,
           result_latitude = NULL,
           result_longitude = NULL,
           result_location_source = NULL,
           reveal_owed = false,
           updated_at = $2
       WHERE site_id = $1
       RETURNING *`,
      [siteId, now],
    ), { locationChanged: true });
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  /**
   * Saves a detection output. A non-usable output never replaces a usable stored
   * result: only `attempted_at`, `detector_version` and `updated_at` move.
   * `reveal_owed` becomes true only on the transition from no usable result to a
   * usable one.
   */
  async saveDetectionResult(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    output: SolarLayoutDetectOutput,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);
    const status: SolarLayoutRowStatus = output.result.status;
    const hasUsable = isUsableDetectedResult(output.result);
    const keep = `(NOT $6 AND ${STORED_RESULT_USABLE_SQL})`;

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = CASE WHEN ${keep} THEN result ELSE $4::jsonb END,
           status = CASE WHEN ${keep} THEN status ELSE $5 END,
           detected_at = CASE WHEN $6 THEN $7 ELSE detected_at END,
           attempted_at = $7,
           detector_version = $8,
           result_latitude = CASE WHEN ${keep} THEN result_latitude ELSE $2 END,
           result_longitude = CASE WHEN ${keep} THEN result_longitude ELSE $3 END,
           result_location_source = CASE WHEN ${keep} THEN result_location_source ELSE $9 END,
           reveal_owed = CASE
             WHEN $6 AND NOT ${STORED_RESULT_USABLE_SQL} THEN true
             ELSE reveal_owed
           END,
           updated_at = $7
       WHERE site_id = $1
         AND latitude = $2
         AND longitude = $3
       RETURNING *`,
      [
        siteId,
        lat,
        lon,
        JSON.stringify(output.result),
        status,
        hasUsable,
        now,
        CURRENT_SOLAR_DETECTOR_VERSION,
        expectedCoords.locationSource,
      ],
    ));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  /** Saves a failed or non-detected attempt, never replacing a usable stored result. */
  async saveDetectionFailure(
    siteId: string,
    expectedCoords: { latitude: number; longitude: number; locationSource: LocationSource | null },
    status: Exclude<SolarLayoutRowStatus, 'pending' | 'detected'>,
    result: DetectedSolarLayoutDTO | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const lat = roundCoord(expectedCoords.latitude);
    const lon = roundCoord(expectedCoords.longitude);
    const keep = STORED_RESULT_USABLE_SQL;

    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout"
       SET result = CASE WHEN ${keep} THEN result ELSE $4::jsonb END,
           status = CASE WHEN ${keep} THEN status ELSE $5 END,
           attempted_at = $6,
           detector_version = $7,
           result_latitude = CASE WHEN ${keep} THEN result_latitude ELSE $2 END,
           result_longitude = CASE WHEN ${keep} THEN result_longitude ELSE $3 END,
           result_location_source = CASE WHEN ${keep} THEN result_location_source ELSE $8 END,
           updated_at = $6
       WHERE site_id = $1
         AND latitude = $2
         AND longitude = $3
       RETURNING *`,
      [
        siteId,
        lat,
        lon,
        result ? JSON.stringify(result) : null,
        status,
        now,
        CURRENT_SOLAR_DETECTOR_VERSION,
        expectedCoords.locationSource,
      ],
    ));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  async setManualLayout(
    siteId: string,
    layout: ManualSolarLayout | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow> {
    const validated = layout === null ? null : validateManualSolarLayout(layout);
    const res = await this.writeAndInvalidateForecast(siteId, client => client.query<RawSolarLayoutRow>(
      `INSERT INTO "SiteSolarLayout" (site_id, manual_layout, manual_set_at, updated_at)
       VALUES ($1, $2::jsonb, $3, $3)
       ON CONFLICT (site_id) DO UPDATE SET
         manual_layout = EXCLUDED.manual_layout,
         manual_set_at = EXCLUDED.manual_set_at,
         updated_at = EXCLUDED.updated_at
       RETURNING *`,
      [siteId, validated ? JSON.stringify(validated) : null, now],
    ));
    return mapRow(res.rows[0]);
  }

  /**
   * Merges a phone's one-time solar setup into the server row without ever
   * overwriting what the server already has. Each group (location, manual
   * layout, result) is applied independently; `updated_at` and the forecast
   * cache only change when at least one group is applied. The empty-row insert
   * followed by `FOR UPDATE` serializes concurrent uploads for a site.
   */
  async importSetup(
    siteId: string,
    upload: SolarSetupUpload,
    now: Date = new Date(),
  ): Promise<{
    row: SiteSolarLayoutRow;
    applied: { location: boolean; manualLayout: boolean; result: boolean };
  }> {
    const client = await this.db.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `INSERT INTO "SiteSolarLayout" (site_id, status) VALUES ($1, 'pending') ON CONFLICT (site_id) DO NOTHING`,
        [siteId],
      );
      const locked = await client.query<RawSolarLayoutRow>(
        'SELECT * FROM "SiteSolarLayout" WHERE site_id = $1 FOR UPDATE',
        [siteId],
      );
      const current = mapRow(locked.rows[0]);

      const applyLocation = current.latitude === null && upload.location !== undefined;
      const applyManual =
        current.manualLayout === null && current.manualSetAt === null && upload.manualLayout !== undefined;

      const location = applyLocation ? upload.location : undefined;
      const lat = location ? roundCoord(location.latitude) : current.latitude;
      const lon = location ? roundCoord(location.longitude) : current.longitude;

      const incoming = upload.result;
      // A usable upload fills in for any non-usable server result; a non-usable
      // upload (a stale failure) only applies when the server has no result at all.
      const resultToApply =
        incoming !== undefined &&
        (isUsableDetectedResult(incoming.result)
          ? !isUsableDetectedResult(current.status === 'detected' ? current.result : null)
          : current.result === null) &&
        lat !== null &&
        lon !== null &&
        roundCoord(lat) === roundCoord(incoming.resultLatitude) &&
        roundCoord(lon) === roundCoord(incoming.resultLongitude) &&
        incoming.detectorVersion === CURRENT_SOLAR_DETECTOR_VERSION
          ? incoming
          : undefined;
      const applyResult = resultToApply !== undefined;
      const manualToApply = applyManual ? upload.manualLayout : undefined;

      let row = current;
      if (applyLocation || applyManual || applyResult) {
        const updated = await client.query<RawSolarLayoutRow>(
          `UPDATE "SiteSolarLayout"
           SET latitude = CASE WHEN $2 THEN $3::numeric ELSE latitude END,
               longitude = CASE WHEN $2 THEN $4::numeric ELSE longitude END,
               location_source = CASE WHEN $2 THEN $5 ELSE location_source END,
               location_set_at = CASE WHEN $2 THEN $1::timestamptz ELSE location_set_at END,
               manual_layout = CASE WHEN $6 THEN $7::jsonb ELSE manual_layout END,
               manual_set_at = CASE WHEN $6 THEN $1::timestamptz ELSE manual_set_at END,
               result = CASE WHEN $8 THEN $9::jsonb ELSE result END,
               status = CASE WHEN $8 THEN $10 ELSE status END,
               detected_at = CASE WHEN $8 THEN $11::timestamptz ELSE detected_at END,
               attempted_at = CASE WHEN $8 THEN $1::timestamptz ELSE attempted_at END,
               detector_version = CASE WHEN $8 THEN $12::smallint ELSE detector_version END,
               result_latitude = CASE WHEN $8 THEN $13::numeric ELSE result_latitude END,
               result_longitude = CASE WHEN $8 THEN $14::numeric ELSE result_longitude END,
               result_location_source = CASE WHEN $8 THEN $15 ELSE result_location_source END,
               updated_at = $1::timestamptz
           WHERE site_id = $16
           RETURNING *`,
          [
            now,
            applyLocation,
            applyLocation ? lat : null,
            applyLocation ? lon : null,
            location ? location.source : null,
            applyManual,
            manualToApply ? JSON.stringify(manualToApply) : null,
            applyResult,
            resultToApply ? JSON.stringify(resultToApply.result) : null,
            resultToApply ? resultToApply.result.status : null,
            resultToApply ? resultToApply.detectedAt : null,
            resultToApply ? resultToApply.detectorVersion : null,
            resultToApply ? roundCoord(resultToApply.resultLatitude) : null,
            resultToApply ? roundCoord(resultToApply.resultLongitude) : null,
            resultToApply ? resultToApply.resultLocationSource : null,
            siteId,
          ],
        );
        row = mapRow(updated.rows[0]);
        await client.query('DELETE FROM "SolarForecastCache" WHERE site_id = $1', [siteId]);
      }
      await client.query('COMMIT');
      return { row, applied: { location: applyLocation, manualLayout: applyManual, result: applyResult } };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
  }

  async acknowledgeReveal(siteId: string): Promise<void> {
    await this.db.query(
      `UPDATE "SiteSolarLayout"
       SET reveal_owed = false,
           updated_at = now()
       WHERE site_id = $1 AND reveal_owed = true`,
      [siteId],
    );
  }
}
