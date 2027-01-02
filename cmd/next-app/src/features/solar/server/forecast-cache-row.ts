import type { SolarForecastCorrectionDTO, SolarForecastIntervalDTO } from '../contracts/forecast';
import { toDate, toNullableDate } from './forecast-dates';

export type CompactIntervalTuple =
  | [number, number, number]
  | [number, number, number, number];

export interface SolarForecastCorrectionSummary {
  /** Optional weather snapshot keyed by UTC hour start in epoch seconds. */
  temperatureC?: Record<number, number>;
  sameDay?: SolarForecastCorrectionDTO;
  dayAhead?: SolarForecastCorrectionDTO;
  laterDays?: SolarForecastCorrectionDTO;
}

export interface ForecastCachePayload {
  siteId: string;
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
}

export interface SolarForecastCacheRow extends ForecastCachePayload {
  providerId: string;
  refreshInFlightUntil: Date | null;
  refreshOwner: string | null;
  updatedAt: Date;
}

export interface RawCacheRow {
  site_id: string;
  provider_id: string;
  fingerprint: string;
  cache_revision: string;
  fetched_at: Date | string;
  coverage_start: Date | string;
  coverage_end: Date | string;
  ac_clip_kw: number | string | null;
  raw_intervals: unknown;
  corrected_intervals: unknown;
  correction_summary: SolarForecastCorrectionSummary | null;
  corrected_at: Date | string;
  actuals_through: Date | string | null;
  refresh_in_flight_until: Date | string | null;
  refresh_owner: string | null;
  updated_at: Date | string;
}

export function serializeIntervals(intervals: SolarForecastIntervalDTO[]): CompactIntervalTuple[] {
  return intervals.map(interval =>
    interval.cautiousPowerKw !== undefined && interval.cautiousPowerKw !== null
      ? [interval.periodStart, interval.periodEnd, interval.powerKw, interval.cautiousPowerKw]
      : [interval.periodStart, interval.periodEnd, interval.powerKw],
  );
}

export function deserializeIntervals(raw: unknown): SolarForecastIntervalDTO[] {
  if (!Array.isArray(raw)) return [];
  const result: SolarForecastIntervalDTO[] = [];
  for (const item of raw) {
    if (!Array.isArray(item) || item.length < 3) continue;
    const periodStart = Number(item[0]);
    const periodEnd = Number(item[1]);
    const powerKw = Number(item[2]);
    if (!Number.isFinite(periodStart) || !Number.isFinite(periodEnd) || !Number.isFinite(powerKw)) {
      continue;
    }
    const cautiousRaw = item.length >= 4 && item[3] !== null && item[3] !== undefined ? Number(item[3]) : null;
    result.push({
      periodStart,
      periodEnd,
      powerKw,
      ...(cautiousRaw !== null && Number.isFinite(cautiousRaw) ? { cautiousPowerKw: cautiousRaw } : {}),
    });
  }
  return result;
}

export function mapCacheRow(row: RawCacheRow): SolarForecastCacheRow {
  return {
    siteId: row.site_id,
    providerId: row.provider_id,
    fingerprint: row.fingerprint,
    cacheRevision: row.cache_revision,
    fetchedAt: toDate(row.fetched_at),
    coverageStart: toDate(row.coverage_start),
    coverageEnd: toDate(row.coverage_end),
    acClipKw: row.ac_clip_kw === null || row.ac_clip_kw === undefined ? null : Number(row.ac_clip_kw),
    rawIntervals: deserializeIntervals(row.raw_intervals),
    correctedIntervals: deserializeIntervals(row.corrected_intervals),
    correctionSummary: row.correction_summary ?? {},
    correctedAt: toDate(row.corrected_at),
    actualsThrough: toNullableDate(row.actuals_through),
    refreshInFlightUntil: toNullableDate(row.refresh_in_flight_until),
    refreshOwner: row.refresh_owner ?? null,
    updatedAt: toDate(row.updated_at),
  };
}
