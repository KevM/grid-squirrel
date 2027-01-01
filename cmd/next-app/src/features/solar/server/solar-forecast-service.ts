import { randomUUID } from 'node:crypto';
import { computeForecastConfiguration } from './forecast-configuration';
import { correctForecast, type ForecastCorrectionDeps } from './forecast-correction';
import { forecastFreshness } from '../domain/forecast-freshness';
import type { SolarForecastResult } from '../contracts/forecast';
import { ForecastHistory } from './forecast-history';
import { OpenMeteoLedger } from './open-meteo-ledger';
import type { SolarForecastCacheRow } from './forecast-cache-row';
import type { Site } from '@/lib/db-types';
import { logEvent, errorFields } from '@/lib/observability';
import { OpenMeteoClient, OpenMeteoClientError, openMeteoForecastWindow } from './open-meteo-client';
import { SiteRepo } from '@/lib/site-repo';
import { aggregateSolarActuals } from './solar-actuals';
import { SolarForecastRepo } from './solar-forecast-repo';
import { computeOpenMeteoForecastWasm, correctSolarForecastWasm } from './solar-forecast-wasm';
import { SolarLayoutRepo } from './solar-layout-repo';

export { computeForecastConfiguration, OPEN_METEO_MODEL_VERSION, type SolarForecastConfiguration } from './forecast-configuration';
export { hourlyTemperatureC } from './forecast-correction';
export { REFRESH_THRESHOLD_MS, MAXIMUM_USABLE_AGE_MS } from '../domain/forecast-freshness';
export type { SolarForecastResult } from '../contracts/forecast';

export const OPEN_METEO_ATTRIBUTION = {
  label: 'Forecast by Open-Meteo.',
  url: 'https://open-meteo.com/',
} as const;

const DEFAULT_MAX_PER_HOUR = 60;

export interface GetSolarForecastOptions {
  /** Read usable cached intervals without demand writes or refresh work. */
  readOnly?: boolean;
  now?: Date;
  allowBlockingRefresh?: boolean;
  scheduleBackground?: (fn: () => Promise<void>) => void;
  deps?: SolarForecastServiceDeps;
}

export interface SolarForecastServiceDeps extends Partial<ForecastCorrectionDeps> {
  layoutRepo?: Pick<SolarLayoutRepo, 'getBySiteId'>;
  forecastRepo?: SolarForecastRepo;
  ledger?: Pick<OpenMeteoLedger, 'reserveOpenMeteoSlot' | 'recordOpenMeteoDeferral' | 'isOpenMeteoDeferred'>;
  openMeteoClient?: OpenMeteoClient;
  siteRepo?: Pick<SiteRepo, 'getSitesByIds'>;
  maxPerHour?: number;
}

const globalForInFlight = globalThis as unknown as {
  __solarForecastInFlight?: Map<string, Promise<SolarForecastResult>>;
};
const inFlightRefreshes = globalForInFlight.__solarForecastInFlight ?? new Map<string, Promise<SolarForecastResult>>();
globalForInFlight.__solarForecastInFlight = inFlightRefreshes;

function cacheFreshness(cached: SolarForecastCacheRow, now: Date, endOfTomorrow: Date) {
  if (!(cached.coverageStart <= now && cached.coverageEnd >= endOfTomorrow)) return 'expired';
  return forecastFreshness(now.getTime() - cached.fetchedAt.getTime());
}

function isCacheUsable(
  cached: SolarForecastCacheRow | null, cacheRevision: string, now: Date, endOfTomorrow: Date,
): cached is SolarForecastCacheRow {
  return cached !== null && cached.cacheRevision === cacheRevision && cacheFreshness(cached, now, endOfTomorrow) !== 'expired';
}

async function touchDemandIfDue(
  deps: ReturnType<typeof resolveDeps>,
  siteId: string,
  lastDemand: Date | null,
  now: Date,
): Promise<void> {
  const needsDemandTouch = !lastDemand || now.getTime() - lastDemand.getTime() >= 3_600_000;
  if (!needsDemandTouch || typeof deps.forecastRepo.touchForecastDemand !== 'function') return;
  await deps.forecastRepo.touchForecastDemand(siteId, now).catch((error) => {
    logEvent('warn', 'solar-forecast.demand-touch-failed', {
      siteId,
      error: errorFields(error),
    });
  });
}

function toReadyResult(cached: SolarForecastCacheRow): SolarForecastResult {
  return {
    status: 'ready',
    intervals: cached.correctedIntervals,
    temperatureC: cached.correctionSummary?.temperatureC,
    fetchedAtSec: Math.floor(cached.fetchedAt.getTime() / 1000),
    attribution: OPEN_METEO_ATTRIBUTION,
  };
}

function resolveDeps(deps?: SolarForecastServiceDeps) {
  return {
    layoutRepo: deps?.layoutRepo ?? new SolarLayoutRepo(),
    forecastRepo: deps?.forecastRepo ?? new SolarForecastRepo(),
    history: deps?.history ?? new ForecastHistory(),
    ledger: deps?.ledger ?? new OpenMeteoLedger(),
    openMeteoClient: deps?.openMeteoClient ?? new OpenMeteoClient(),
    siteRepo: deps?.siteRepo ?? new SiteRepo(),
    readActuals:
      deps?.readActuals ??
      ((params: { siteId: string; timeZone: string; now: Date }) => aggregateSolarActuals(params)),
    computeForecastWasm: deps?.computeForecastWasm ?? computeOpenMeteoForecastWasm,
    correctForecastWasm: deps?.correctForecastWasm ?? correctSolarForecastWasm,
    maxPerHour: deps?.maxPerHour ?? (Number(process.env.OPEN_METEO_MAX_PER_HOUR) || DEFAULT_MAX_PER_HOUR),
  };
}

export async function getSolarForecastForSite(
  site: Pick<Site, 'id' | 'timezone'>,
  options: GetSolarForecastOptions = {},
): Promise<SolarForecastResult> {
  const now = options.now ?? new Date();
  const deps = resolveDeps(options.deps);
  const { end: endOfTomorrow } = openMeteoForecastWindow(now, site.timezone);

  // Fast path: one joined read. Layout writes delete the cache row
  // (SolarLayoutRepo), so a fresh row is valid for the current layout and the
  // layout itself need not be read or fingerprinted.
  const read = await deps.forecastRepo.getCacheWithDemand(site.id);
  if (read && cacheFreshness(read.cache, now, endOfTomorrow) === 'fresh') {
    if (!options.readOnly) await touchDemandIfDue(deps, site.id, read.lastForecastRequestedAt, now);
    return toReadyResult(read.cache);
  }

  // Slow path: missing, stale or partially covering cache.
  const layoutRow = await deps.layoutRepo.getBySiteId(site.id);
  const config = computeForecastConfiguration(site, layoutRow);
  if (!config) {
    return { status: 'none' };
  }
  if (!options.readOnly) await touchDemandIfDue(deps, site.id, layoutRow?.lastForecastRequestedAt ?? null, now);

  const cached = read?.cache ?? null;
  const usable = isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow);
  if (!options.readOnly && !usable && options.allowBlockingRefresh) {
    return refreshSolarForecastForSite(site, now, options.deps);
  }

  if (!options.readOnly && options.scheduleBackground) {
    options.scheduleBackground(async () => {
      try {
        await refreshSolarForecastForSite(site, now, options.deps);
      } catch (error) {
        logEvent('warn', 'solar-forecast.background-refresh-failed', {
          siteId: site.id,
          error: errorFields(error),
        });
      }
    });
  }

  return usable ? toReadyResult(cached) : { status: 'none' };
}

export async function refreshSolarForecastForSite(
  site: Pick<Site, 'id' | 'timezone'>,
  now: Date = new Date(),
  rawDeps?: SolarForecastServiceDeps,
): Promise<SolarForecastResult> {
  const deps = resolveDeps(rawDeps);
  const layoutRow = await deps.layoutRepo.getBySiteId(site.id);
  const config = computeForecastConfiguration(site, layoutRow);
  if (!layoutRow || !config) {
    return { status: 'none' };
  }

  const flightKey = `${site.id}#${config.cacheRevision}`;
  const existingFlight = inFlightRefreshes.get(flightKey);
  if (existingFlight) {
    return existingFlight;
  }

  const runPromise = (async (): Promise<SolarForecastResult> => {
    const owner = randomUUID();
    const leased = await deps.forecastRepo.acquireRefreshLease(site.id, owner, 30, now);
    if (!leased) {
      const { end: endOfTomorrow } = openMeteoForecastWindow(now, site.timezone);
      const cached = await deps.forecastRepo.getCache(site.id);
      if (isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow)) {
        return toReadyResult(cached);
      }
      return { status: 'none' };
    }

    try {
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
        layoutUpdatedAt: layoutRow.updatedAt,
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
    } finally {
      await deps.forecastRepo.releaseRefreshLease(site.id, owner).catch(() => undefined);
    }
  })();

  inFlightRefreshes.set(flightKey, runPromise);
  try {
    return await runPromise;
  } finally {
    if (inFlightRefreshes.get(flightKey) === runPromise) {
      inFlightRefreshes.delete(flightKey);
    }
  }
}

export interface RefreshDueSolarForecastsSummary {
  checked: number;
  refreshed: number;
  stopped?: 'budget' | 'deferred';
  sites: Array<{ siteId: string; status: 'ready' | 'none' }>;
}

export async function refreshDueSolarForecasts(options: {
  maxTimeMs?: number;
  maxSites?: number;
  now?: Date;
  deps?: SolarForecastServiceDeps;
} = {}): Promise<RefreshDueSolarForecastsSummary> {
  const maxTimeMs = options.maxTimeMs ?? 40_000;
  const maxSites = options.maxSites ?? 10;
  const now = options.now ?? new Date();
  const deps = resolveDeps(options.deps);
  const startedMs = Date.now();

  const dueSiteIds = await deps.forecastRepo.listDueSiteIds(now, maxSites);
  const sites: Array<{ siteId: string; status: 'ready' | 'none' }> = [];
  let refreshed = 0;
  let stopped: 'budget' | 'deferred' | undefined;

  for (const siteId of dueSiteIds) {
    if (Date.now() - startedMs >= maxTimeMs) {
      stopped = 'budget';
      break;
    }

    const [site] = await deps.siteRepo.getSitesByIds([siteId]);
    if (!site) {
      sites.push({ siteId, status: 'none' });
      continue;
    }

    const res = await refreshSolarForecastForSite(site, new Date(), options.deps);
    sites.push({ siteId, status: res.status });
    if (res.status === 'ready') {
      refreshed += 1;
    } else if (await deps.ledger.isOpenMeteoDeferred(new Date())) {
      stopped = 'deferred';
      break;
    }
  }

  return {
    checked: sites.length,
    refreshed,
    ...(stopped ? { stopped } : {}),
    sites,
  };
}
