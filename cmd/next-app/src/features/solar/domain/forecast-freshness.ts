import type { SolarForecastResult } from '../contracts/forecast';

export const REFRESH_THRESHOLD_MS = 3 * 3600 * 1000;
export const MAXIMUM_USABLE_AGE_MS = 6 * 3600 * 1000;

export function forecastFreshness(ageMs: number) {
  if (!(ageMs >= 0 && ageMs <= MAXIMUM_USABLE_AGE_MS)) return 'expired';
  return ageMs < REFRESH_THRESHOLD_MS ? 'fresh' : 'stale';
}

export function usableForPlanning(
  result: SolarForecastResult, now: Date,
): result is Extract<SolarForecastResult, { status: 'ready' }> {
  return result.status === 'ready' && forecastFreshness(now.getTime() - result.fetchedAtSec * 1000) !== 'expired';
}
