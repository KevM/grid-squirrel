import { randomUUID } from 'node:crypto';
import type { SolarForecastResult } from '../contracts/forecast';
import type { Site } from '@/lib/db-types';
import { logEvent, errorFields } from '@/lib/observability';
import { REFRESH_LEASE_SECONDS } from './forecast-lease';
import { OpenMeteoClientError, openMeteoForecastWindow } from './open-meteo-client';
import { correctForecast } from './forecast-correction';
import { isCacheUsable, toReadyResult } from './forecast-result';
import type { ForecastDependencies } from './forecast-dependencies';
import type { SolarForecastConfiguration } from './forecast-configuration';

const globalForInFlight = globalThis as unknown as {
  __solarForecastInFlight?: Map<string, Promise<SolarForecastResult>>;
};
const inFlightRefreshes = globalForInFlight.__solarForecastInFlight ?? new Map<string, Promise<SolarForecastResult>>();
globalForInFlight.__solarForecastInFlight = inFlightRefreshes;

interface RefreshInput {
  site: Pick<Site, 'id' | 'timezone'>;
  config: SolarForecastConfiguration;
  layoutUpdatedAt: Date;
  now: Date;
  deps: ForecastDependencies;
}

export async function refreshConfiguredForecast(input: RefreshInput): Promise<SolarForecastResult> {
  const { site, config } = input;
  const flightKey = `${site.id}#${config.cacheRevision}`;
  const existingFlight = inFlightRefreshes.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const runPromise = refreshWithLease(input);
  inFlightRefreshes.set(flightKey, runPromise);
  try {
    return await runPromise;
  } finally {
    if (inFlightRefreshes.get(flightKey) === runPromise) {
      inFlightRefreshes.delete(flightKey);
    }
  }
}

async function refreshWithLease(input: RefreshInput): Promise<SolarForecastResult> {
  const { site, config, now, deps } = input;
  const owner = randomUUID();
  const leased = await deps.forecastRepo.acquireRefreshLease(site.id, owner, REFRESH_LEASE_SECONDS, now);
  if (!leased) {
    const { end: endOfTomorrow } = openMeteoForecastWindow(now, site.timezone);
    const cached = await deps.forecastRepo.getCache(site.id);
    if (isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow)) {
      return toReadyResult(cached);
    }
    return { status: 'none' };
  }

  try {
    return await fetchAndSave(input);
  } finally {
    await deps.forecastRepo.releaseRefreshLease(site.id, owner).catch(() => undefined);
  }
}

async function fetchAndSave({ site, config, layoutUpdatedAt, now, deps }: RefreshInput): Promise<SolarForecastResult> {
  const reservation = await deps.ledger.reserveOpenMeteoSlot(now, deps.maxPerHour);
  if (!reservation.granted) {
    logEvent('info', 'solar-forecast.ledger-refused', {
      siteId: site.id,
      reason: reservation.reason,
    });
    return { status: 'none' };
  }

  let weather;
  try {
    weather = await deps.openMeteoClient.forecast(config.location);
  } catch (error) {
    if (error instanceof OpenMeteoClientError && error.category === 'deferred') {
      await deps.ledger.recordOpenMeteoDeferral(
        error.deferredUntil ?? new Date(now.getTime() + 3_600_000),
      );
    }
    logEvent('warn', 'solar-forecast.fetch-failed', {
      siteId: site.id,
      category: error instanceof OpenMeteoClientError ? error.category : 'unknown',
      error: errorFields(error),
    });
    return { status: 'none' };
  }

  const correction = await correctForecast(site, config, weather, now, deps);
  if (!correction) return { status: 'none' };

  // Conditional on the layout row still being the one this refresh read, so
  // a layout write (which deletes the cache) is never overwritten by a
  // forecast computed from the previous layout.
  const saved = await deps.forecastRepo.upsertCache({
    siteId: site.id,
    layoutUpdatedAt,
    providerId: 'open-meteo',
    fingerprint: config.fingerprint,
    cacheRevision: config.cacheRevision,
    fetchedAt: now,
    ...correction,
  });

  if (!saved) {
    logEvent('info', 'solar-forecast.stale-refresh-discarded', { siteId: site.id });
    return { status: 'none' };
  }
  return toReadyResult(saved);
}
