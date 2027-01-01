import type {
  DetectedSolarLayoutDTO, SiteSolarLayoutRow, LocationSource,
  SolarLayoutRowStatus, ManualSolarLayout,
} from '../contracts/layout';

export interface RawSolarLayoutRow {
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

export function mapRow(row: RawSolarLayoutRow): SiteSolarLayoutRow {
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
