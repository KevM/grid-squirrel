import { addDaysInSiteTimezone, formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import type { SolarForecastHourEnergy } from '../contracts/forecast';

export type SolarForecastCohort = 'same_day' | 'day_ahead' | 'later_days';

export interface HistoryHourEntry {
  wh: number;
  fetchedAt: number;
}

interface ForecastBucket {
  cohort: SolarForecastCohort;
  localDay: string;
  hours: Record<string, HistoryHourEntry>;
}

/** Group by site day, retaining UTC keys so both hours of a clock change survive. */
export function groupForecastHours(fetchedAtSec: number, timeZone: string, rawHours: SolarForecastHourEnergy[]) {
  const buckets = new Map<SolarForecastCohort, ForecastBucket>();
  if (!rawHours.length) return [];
  const today = formatSiteDate(new Date(fetchedAtSec * 1000), timeZone);
  const midnight = parseSiteLocalDateToMidnight(today, timeZone);
  const byDay = new Map<string, SolarForecastCohort>([
    [today, 'same_day'],
    [formatSiteDate(addDaysInSiteTimezone(midnight, 1, timeZone), timeZone), 'day_ahead'],
    [formatSiteDate(addDaysInSiteTimezone(midnight, 2, timeZone), timeZone), 'later_days'],
  ]);
  for (const { hourStartSec, energyWh } of rawHours) {
    if (!Number.isFinite(hourStartSec) || !Number.isFinite(energyWh) || energyWh < 0) continue;
    const localDay = formatSiteDate(new Date(hourStartSec * 1000), timeZone);
    const cohort = byDay.get(localDay);
    if (!cohort || (cohort === 'same_day' && hourStartSec < fetchedAtSec)) continue;
    let bucket = buckets.get(cohort);
    if (!bucket) {
      bucket = { cohort, localDay, hours: {} };
      buckets.set(cohort, bucket);
    }
    bucket.hours[String(hourStartSec)] = { wh: energyWh, fetchedAt: fetchedAtSec };
  }
  return [...buckets.values()];
}
