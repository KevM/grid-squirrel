import type { Pool } from 'pg';
import type { SiteSolarLayoutRow } from '../contracts/layout';
import { roundCoord } from '../domain/layout-validation';
import type { SolarSetupUpload } from '../domain/setup-upload';
import { mapRow, type RawSolarLayoutRow } from './layout-row';
import { mergeSetup } from '../domain/setup-merge';
import { lockLayout, writeLayout } from './layout-transaction';

/**
 * Merges a phone's one-time solar setup into the server row without ever
 * overwriting what the server already has. Each group (location, manual
 * layout, result) is applied independently; `updated_at` and the forecast
 * cache only change when at least one group is applied. The empty-row insert
 * followed by `FOR UPDATE` serializes concurrent uploads for a site.
 */
export async function importSetup(
  db: Pool,
  siteId: string,
  upload: SolarSetupUpload,
  now: Date = new Date(),
): Promise<{
  row: SiteSolarLayoutRow;
  applied: { location: boolean; manualLayout: boolean; result: boolean };
}> {
  return writeLayout(db, siteId, async client => {
    const current = await lockLayout(client, siteId);

    const { location, lat, lon, resultToApply, manualToApply, applied } = mergeSetup(current, upload);
    const { location: applyLocation, manualLayout: applyManual, result: applyResult } = applied;
    const invalidate = applyLocation || applyManual || applyResult;
    let row = current;
    if (invalidate) {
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
    }
    return { value: { row, applied }, invalidate, locationChanged: applyLocation };
  });
}
