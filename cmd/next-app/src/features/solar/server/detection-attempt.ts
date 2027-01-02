import { isUsableDetectedResult } from '../domain/effective-layout';
import type { PoolClient } from 'pg';
import type { DetectedSolarLayoutDTO, LocationSource, SolarLayoutRowStatus } from '../contracts/layout';
import { CURRENT_SOLAR_DETECTOR_VERSION } from '../domain/detected-layout';
import { roundCoord } from '../domain/layout-validation';
import type { RawSolarLayoutRow } from './layout-row';

export interface DetectionLocation {
  latitude: number;
  longitude: number;
  locationSource: LocationSource | null;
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

// Match the original coordinates in the write itself so a late response cannot replace a moved site.
export function saveDetectionAttempt(
  client: PoolClient,
  siteId: string,
  location: DetectionLocation,
  attempt:
    | { result: DetectedSolarLayoutDTO; now: Date }
    | { failure: Exclude<SolarLayoutRowStatus, 'pending' | 'detected'>; result: DetectedSolarLayoutDTO | null; now: Date },
) {
  const { result, now } = attempt;
  const status = 'failure' in attempt ? attempt.failure : attempt.result.status;
  const hasUsable = !('failure' in attempt) && isUsableDetectedResult(attempt.result);
  const keep = `(NOT $6 AND ${STORED_RESULT_USABLE_SQL})`;

  return client.query<RawSolarLayoutRow>(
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
      roundCoord(location.latitude),
      roundCoord(location.longitude),
      result === null ? null : JSON.stringify(result),
      status,
      hasUsable,
      now,
      CURRENT_SOLAR_DETECTOR_VERSION,
      location.locationSource,
    ],
  );
}
