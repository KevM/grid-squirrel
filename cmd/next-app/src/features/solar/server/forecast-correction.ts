import type { Site } from '@/lib/db-types';
import type { OpenMeteoWeatherDTO, SolarActualsHourDTO } from '../contracts/forecast';
import type { ForecastHistory } from './forecast-history';
import type { SolarForecastConfiguration } from './forecast-configuration';
import type { computeOpenMeteoForecastWasm, correctSolarForecastWasm } from './solar-forecast-wasm';
import { openMeteoForecastWindow } from './open-meteo-client';
import { SOLAR_ACTUALS_DAYS } from './solar-actuals';
import { addDaysInSiteTimezone, formatSiteDate, getSiteMidnight } from '@/lib/date-utils';

export function hourlyTemperatureC(weather: OpenMeteoWeatherDTO): Record<number, number> | undefined {
  const { time, temperature_2m: values } = weather.hourly;
  if (weather.hourly_units.temperature_2m !== '°C' || !Array.isArray(values)) return;
  const hours: Record<number, number> = {};
  time.forEach((second, i) => {
    const value = values[i];
    if (Number.isSafeInteger(second) && second % 3600 === 0 && typeof value === 'number'
        && Number.isFinite(value) && value >= -90 && value <= 60) hours[second] = value;
  });
  return hours;
}

export interface ForecastCorrectionDeps {
  history: Pick<ForecastHistory, 'upsertHistoryCohorts' | 'readHistoryCohorts'>;
  readActuals: (params: { siteId: string; timeZone: string; now: Date }) => Promise<SolarActualsHourDTO[]>;
  computeForecastWasm: typeof computeOpenMeteoForecastWasm;
  correctForecastWasm: typeof correctSolarForecastWasm;
}

export async function correctForecast(
  site: Pick<Site, 'id' | 'timezone'>,
  config: SolarForecastConfiguration,
  weather: OpenMeteoWeatherDTO,
  now: Date,
  deps: ForecastCorrectionDeps,
) {
  const todayMidnight = getSiteMidnight(now, site.timezone);
  const { start: windowStart, end: windowEnd } = openMeteoForecastWindow(now, site.timezone);
  const windowStartSec = windowStart.getTime() / 1000;
  const windowEndSec = windowEnd.getTime() / 1000;

  const { intervals: rawIntervals, rawHours } = await deps.computeForecastWasm({
    weather,
    layout: config.layout,
    location: config.location,
    windowStartSec,
    windowEndSec,
    timeZone: site.timezone,
    retainingAdjacentDays: true,
  });

  if (rawIntervals.length === 0) {
    return null;
  }

  const fetchedAtSec = now.getTime() / 1000;
  await deps.history.upsertHistoryCohorts(
    site.id,
    config.fingerprint,
    fetchedAtSec,
    site.timezone,
    rawHours,
  );

  const fromLocalDay = formatSiteDate(
    addDaysInSiteTimezone(todayMidnight, -SOLAR_ACTUALS_DAYS, site.timezone),
    site.timezone,
  );
  const [actuals, cohorts] = await Promise.all([
    deps.readActuals({ siteId: site.id, timeZone: site.timezone, now }),
    deps.history.readHistoryCohorts(site.id, config.fingerprint, fromLocalDay, fetchedAtSec),
  ]);

  const corrected = await deps.correctForecastWasm({
    intervals: rawIntervals,
    fetchedAtSec,
    nowSec: fetchedAtSec,
    timeZone: site.timezone,
    acClipKw: config.layout.acClipKw,
    sameDayPastForecast: cohorts.sameDayPastForecast,
    dayAheadPastForecast: cohorts.dayAheadPastForecast,
    laterDaysPastForecast: cohorts.laterDaysPastForecast,
    actuals,
  });

  const coverageStartSec = rawIntervals.reduce(
    (min, item) => Math.min(min, item.periodStart),
    rawIntervals[0].periodStart,
  );
  const coverageEndSec = rawIntervals.reduce(
    (max, item) => Math.max(max, item.periodEnd),
    rawIntervals[0].periodEnd,
  );
  const maxActualHourSec = actuals.reduce<number | null>(
    (max, item) => (max === null || item.hourStartSec > max ? item.hourStartSec : max),
    null,
  );

  return {
    coverageStart: new Date(coverageStartSec * 1000),
    coverageEnd: new Date(coverageEndSec * 1000),
    acClipKw: config.layout.acClipKw ?? null,
    rawIntervals,
    correctedIntervals: corrected.intervals,
    correctionSummary: {
      temperatureC: hourlyTemperatureC(weather),
      sameDay: corrected.sameDay,
      dayAhead: corrected.dayAhead,
      laterDays: corrected.laterDays,
    },
    correctedAt: now,
    actualsThrough: maxActualHourSec !== null ? new Date((maxActualHourSec + 3600) * 1000) : null,
  };
}
