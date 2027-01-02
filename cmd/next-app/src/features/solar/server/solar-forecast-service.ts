import { computeForecastConfiguration } from './forecast-configuration';
import type { SolarForecastResult } from '../contracts/forecast';
import type { Site } from '@/lib/db-types';
import { logEvent, errorFields } from '@/lib/observability';
import { runForecastBatch, type RefreshDueSolarForecastsSummary } from './forecast-batch';
import { demandCutoff } from './forecast-demand';
import { openMeteoForecastWindow } from './open-meteo-client';
import { resolveDeps, type SolarForecastServiceDeps, type ForecastDependencies } from './forecast-dependencies';
import { cacheFreshness, isCacheUsable, toReadyResult } from './forecast-result';
import { refreshConfiguredForecast } from './forecast-refresh';

export type { SolarForecastServiceDeps } from './forecast-dependencies';
export { OPEN_METEO_ATTRIBUTION } from './forecast-result';
export { computeForecastConfiguration, OPEN_METEO_MODEL_VERSION, type SolarForecastConfiguration } from './forecast-configuration';
export { hourlyTemperatureC } from './forecast-correction';
export { REFRESH_THRESHOLD_MS, MAXIMUM_USABLE_AGE_MS } from '../domain/forecast-freshness';
export type { SolarForecastResult } from '../contracts/forecast';

export interface GetSolarForecastOptions {
  /** Read usable cached intervals without demand writes or refresh work. */
  readOnly?: boolean;
  now?: Date;
  allowBlockingRefresh?: boolean;
  scheduleBackground?: (fn: () => Promise<void>) => void;
  deps?: SolarForecastServiceDeps;
}

async function touchDemandIfDue(
  deps: ForecastDependencies,
  siteId: string,
  lastDemand: Date | null,
  now: Date,
): Promise<void> {
  const needsDemandTouch = !lastDemand || lastDemand < demandCutoff(now);
  if (!needsDemandTouch || typeof deps.forecastRepo.touchForecastDemand !== 'function') return;
  await deps.forecastRepo.touchForecastDemand(siteId, now).catch((error) => {
    logEvent('warn', 'solar-forecast.demand-touch-failed', {
      siteId,
      error: errorFields(error),
    });
  });
}

async function loadConfiguration(site: Pick<Site, 'id' | 'timezone'>, deps: ForecastDependencies) {
  const layout = await deps.layoutRepo.getBySiteId(site.id);
  const config = computeForecastConfiguration(site, layout);
  return layout && config ? { config, layoutUpdatedAt: layout.updatedAt, lastDemand: layout.lastForecastRequestedAt } : null;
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
  const loaded = await loadConfiguration(site, deps);
  if (!loaded) return { status: 'none' };
  const { config, layoutUpdatedAt, lastDemand } = loaded;
  if (!options.readOnly) await touchDemandIfDue(deps, site.id, lastDemand ?? null, now);

  const cached = read?.cache ?? null;
  const usable = isCacheUsable(cached, config.cacheRevision, now, endOfTomorrow);
  if (!options.readOnly && !usable && options.allowBlockingRefresh) {
    return refreshConfiguredForecast({ site, config, layoutUpdatedAt, now, deps });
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
  // Scheduled refreshes load the current layout when the work actually runs.
  const loaded = await loadConfiguration(site, deps);
  if (!loaded) return { status: 'none' };
  return refreshConfiguredForecast({ site, ...loaded, now, deps });
}

export type { RefreshDueSolarForecastsSummary } from './forecast-batch';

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
  return runForecastBatch({
    maxTimeMs,
    loadDue: () => deps.forecastRepo.listDueSites(now, maxSites),
    refresh: site => refreshSolarForecastForSite(site, new Date(), options.deps),
    isDeferred: () => deps.ledger.isOpenMeteoDeferred(new Date()),
  });
}
