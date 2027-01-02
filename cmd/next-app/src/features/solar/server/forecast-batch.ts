import type { Site } from '@/lib/db-types';
import type { SolarForecastResult } from '../contracts/forecast';

export type ForecastSite = Pick<Site, 'id' | 'timezone'>;

export interface RefreshDueSolarForecastsSummary {
  checked: number;
  refreshed: number;
  stopped?: 'budget' | 'deferred';
  sites: Array<{ siteId: string; status: 'ready' | 'none' }>;
}

// The budget includes the initial query. Keep refreshes sequential so a
// provider deferral stops the next site before it consumes another slot.
export async function runForecastBatch(options: {
  maxTimeMs: number;
  loadDue: () => Promise<ForecastSite[]>;
  refresh: (site: ForecastSite) => Promise<Pick<SolarForecastResult, 'status'>>;
  isDeferred: () => Promise<boolean>;
}): Promise<RefreshDueSolarForecastsSummary> {
  const startedMs = Date.now();

  const dueSites = await options.loadDue();
  const sites: Array<{ siteId: string; status: 'ready' | 'none' }> = [];
  let refreshed = 0;
  let stopped: 'budget' | 'deferred' | undefined;

  for (const site of dueSites) {
    if (Date.now() - startedMs >= options.maxTimeMs) {
      stopped = 'budget';
      break;
    }

    const res = await options.refresh(site);
    sites.push({ siteId: site.id, status: res.status });
    if (res.status === 'ready') {
      refreshed += 1;
    } else if (await options.isDeferred()) {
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
