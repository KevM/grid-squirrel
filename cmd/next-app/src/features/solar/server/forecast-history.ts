import type { Pool } from 'pg';
import { pool } from '@/lib/db';
import type { SolarForecastHourEnergy } from '../contracts/forecast';
import { groupForecastHours, type SolarForecastCohort, type HistoryHourEntry } from '../domain/forecast-cohorts';

interface RawHistoryRow {
  cohort: SolarForecastCohort;
  hours: Record<string, HistoryHourEntry> | null;
}

export class ForecastHistory {
  constructor(private readonly db: Pool = pool) {}

  /**
   * Merges raw UTC forecast hours into 1-row-per-local-day cohort rows, enforcing
   * `SolarForecastHistory.pastForecast` rules:
   * - `same_day`: `hourLocalDay === fetchLocalDay && fetchedAtSec <= hourStartSec`
   * - `day_ahead`: `hourLocalDay === addDays(fetchLocalDay, 1)`
   * - `later_days`: `hourLocalDay === addDays(fetchLocalDay, 2)`
   * - Existing hours are only overwritten when `fetchedAtSec > existing.fetchedAt`.
   */
  async upsertHistoryCohorts(
    siteId: string,
    fingerprint: string,
    fetchedAtSec: number,
    timeZone: string,
    rawHours: SolarForecastHourEnergy[],
  ): Promise<void> {
    for (const bucket of groupForecastHours(fetchedAtSec, timeZone, rawHours)) {
      await this.db.query(
        `INSERT INTO "SolarForecastHistory" (site_id, fingerprint, cohort, local_day, hours, updated_at)
         VALUES ($1, $2, $3, $4::date, $5::jsonb, now())
         ON CONFLICT (site_id, fingerprint, cohort, local_day) DO UPDATE SET
           hours = COALESCE(
             (
               SELECT jsonb_object_agg(
                 k,
                 CASE
                   WHEN cur.v IS NULL THEN inc.v
                   WHEN inc.v IS NULL THEN cur.v
                   WHEN (inc.v->>'fetchedAt')::double precision > (cur.v->>'fetchedAt')::double precision THEN inc.v
                   ELSE cur.v
                 END
               )
               FROM jsonb_each("SolarForecastHistory".hours) AS cur(k, v)
               FULL OUTER JOIN jsonb_each(EXCLUDED.hours) AS inc(k, v) USING (k)
             ),
             '{}'::jsonb
           ),
           updated_at = now()`,
        [siteId, fingerprint, bucket.cohort, bucket.localDay, JSON.stringify(bucket.hours)],
      );
    }
  }

  async readHistoryCohorts(
    siteId: string,
    fingerprint: string,
    fromLocalDay: string,
    nowSec: number,
  ): Promise<{
    sameDayPastForecast: SolarForecastHourEnergy[];
    dayAheadPastForecast: SolarForecastHourEnergy[];
    laterDaysPastForecast: SolarForecastHourEnergy[];
  }> {
    const res = await this.db.query<RawHistoryRow>(
      `SELECT cohort, hours
       FROM "SolarForecastHistory"
       WHERE site_id = $1
         AND fingerprint = $2
         AND local_day >= $3::date`,
      [siteId, fingerprint, fromLocalDay],
    );

    const sameDayMap = new Map<number, number>();
    const dayAheadMap = new Map<number, number>();
    const laterDaysMap = new Map<number, number>();

    for (const row of res.rows) {
      const target =
        row.cohort === 'same_day'
          ? sameDayMap
          : row.cohort === 'day_ahead'
            ? dayAheadMap
            : row.cohort === 'later_days'
              ? laterDaysMap
              : undefined;
      if (!target) continue;
      const hours = row.hours ?? {};
      for (const [hourKey, entry] of Object.entries(hours)) {
        const hourStartSec = Number(hourKey);
        if (
          !Number.isFinite(hourStartSec) ||
          hourStartSec >= nowSec ||
          !entry ||
          !Number.isFinite(entry.wh)
        ) {
          continue;
        }
        target.set(hourStartSec, entry.wh);
      }
    }

    const toSortedList = (map: Map<number, number>): SolarForecastHourEnergy[] =>
      Array.from(map.entries())
        .sort(([a], [b]) => a - b)
        .map(([hourStartSec, energyWh]) => ({ hourStartSec, energyWh }));

    return {
      sameDayPastForecast: toSortedList(sameDayMap),
      dayAheadPastForecast: toSortedList(dayAheadMap),
      laterDaysPastForecast: toSortedList(laterDaysMap),
    };
  }

}
