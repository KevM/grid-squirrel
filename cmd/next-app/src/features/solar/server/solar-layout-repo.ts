import type { Pool, PoolClient, QueryResult } from 'pg';
import { pool } from '@/lib/db';
import type {
  DetectedSolarLayoutDTO, SolarLayoutDetectOutput, SiteSolarLayoutRow, LocationSource,
  SolarLayoutRowStatus, ManualSolarLayout,
} from '../contracts/layout';
import { saveDetectionAttempt, type DetectionLocation } from './detection-attempt';
import { setLocation, clearLocation } from './layout-location';
import { importSetup } from './layout-import';
import { validateManualSolarLayout } from '../domain/manual-layout';
import type { SolarSetupUpload } from '../domain/setup-upload';

import { mapRow, type RawSolarLayoutRow } from './layout-row';
import { writeLayout } from './layout-transaction';

export class SolarLayoutRepo {
  constructor(private readonly db: Pool = pool) {}

  /**
   * Runs a layout write and, when it changed a row, deletes that site's
   * `SolarForecastCache` row in the same transaction. The forecast read path
   * trusts a fresh cache row without re-reading the layout, so every write that
   * can change `computeForecastConfiguration` output must go through writeLayout.
   * The layout row stays locked until commit, so a concurrent guarded
   * `upsertCache` either committed first (and is deleted here) or sees the new
   * `updated_at` and writes nothing.
   */
  private async writeAndInvalidateForecast(
    siteId: string,
    write: (client: PoolClient) => Promise<QueryResult<RawSolarLayoutRow>>,
  ): Promise<QueryResult<RawSolarLayoutRow>> {
    return writeLayout(this.db, siteId, async client => {
      const value = await write(client);
      return { value, invalidate: Boolean(value.rows[0]) };
    });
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
    return setLocation(this.db, siteId, location, now);
  }

  async clearLocation(siteId: string, now: Date = new Date()): Promise<SiteSolarLayoutRow | null> {
    return clearLocation(this.db, siteId, now);
  }

  /**
   * Saves a detection output. A non-usable output never replaces a usable stored
   * result: only `attempted_at`, `detector_version` and `updated_at` move.
   * `reveal_owed` becomes true only on the transition from no usable result to a
   * usable one.
   */
  async saveDetectionResult(
    siteId: string,
    expectedCoords: DetectionLocation,
    output: SolarLayoutDetectOutput,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const res = await this.writeAndInvalidateForecast(siteId, client => saveDetectionAttempt(client, siteId, expectedCoords, {
      result: output.result, now,
    }));
    return res.rows[0] ? mapRow(res.rows[0]) : null;
  }

  /** Saves a failed or non-detected attempt, never replacing a usable stored result. */
  async saveDetectionFailure(
    siteId: string,
    expectedCoords: DetectionLocation,
    status: Exclude<SolarLayoutRowStatus, 'pending' | 'detected'>,
    result: DetectedSolarLayoutDTO | null,
    now: Date = new Date(),
  ): Promise<SiteSolarLayoutRow | null> {
    const res = await this.writeAndInvalidateForecast(siteId, client => saveDetectionAttempt(client, siteId, expectedCoords, {
      result, failure: status, now,
    }));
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

  importSetup(siteId: string, upload: SolarSetupUpload, now = new Date()) {
    return importSetup(this.db, siteId, upload, now);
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
