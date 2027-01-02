import { forecastFreshness } from '../domain/forecast-freshness';
import type { SolarForecastResult } from '../contracts/forecast';
import type { SolarForecastCacheRow } from './forecast-cache-row';

export const OPEN_METEO_ATTRIBUTION = {
  label: 'Forecast by Open-Meteo.',
  url: 'https://open-meteo.com/',
} as const;

export function cacheFreshness(cached: SolarForecastCacheRow, now: Date, endOfTomorrow: Date) {
  if (!(cached.coverageStart <= now && cached.coverageEnd >= endOfTomorrow)) return 'expired';
  return forecastFreshness(now.getTime() - cached.fetchedAt.getTime());
}

export function isCacheUsable(
  cached: SolarForecastCacheRow | null, cacheRevision: string, now: Date, endOfTomorrow: Date,
): cached is SolarForecastCacheRow {
  return cached !== null && cached.cacheRevision === cacheRevision && cacheFreshness(cached, now, endOfTomorrow) !== 'expired';
}

export function toReadyResult(cached: SolarForecastCacheRow): SolarForecastResult {
  return {
    status: 'ready',
    intervals: cached.correctedIntervals,
    temperatureC: cached.correctionSummary?.temperatureC,
    fetchedAtSec: Math.floor(cached.fetchedAt.getTime() / 1000),
    attribution: OPEN_METEO_ATTRIBUTION,
  };
}
