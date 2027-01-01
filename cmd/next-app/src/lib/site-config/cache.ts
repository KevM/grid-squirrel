import { unstable_cache } from 'next/cache';
import { formatSiteDate } from '../date-utils';
import type { SiteWithTariffs } from '../db-types';
import { isNextCacheUnavailableError, revalidateSiteConfig, siteConfigTag } from '../next-cache-utils';
import { getRequestContext } from '../request-context';
import { serviceBillingReads } from '../utility-service-billing';
import { loadSitesFromDB, type SiteQueryOptions } from './store';

// Use global cache to persist across reloads in dev
interface SiteCacheEntry {
    data: SiteWithTariffs;
    serviceBilling: boolean;
    expires: number;
    effectiveDate: string;
}

interface CrossInstanceSiteConfig {
    site: SiteWithTariffs;
    effectiveDate: string;
}

const globalForCache = global as unknown as { siteCache: Map<string, SiteCacheEntry> };
const siteCache = globalForCache.siteCache || new Map<string, SiteCacheEntry>();
if (process.env.NODE_ENV !== 'production') globalForCache.siteCache = siteCache;
const CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const SITE_CONFIG_REVALIDATE_SECONDS = 60 * 60 * 24;

function rehydrateSiteWithTariffs(site: SiteWithTariffs): SiteWithTariffs {
    return {
        ...site,
        updated: new Date(site.updated),
        installed: new Date(site.installed),
        fresh_history_start: site.fresh_history_start ? new Date(site.fresh_history_start) : null,
        billing_start_day_confirmed_at: site.billing_start_day_confirmed_at
            ? new Date(site.billing_start_day_confirmed_at)
            : null,
        tariffs: site.tariffs.map(tariff => ({
            ...tariff,
            updated: new Date(tariff.updated),
        })),
    };
}

export async function readSiteConfigs(siteIds: string[], options?: SiteQueryOptions): Promise<SiteWithTariffs[]> {
    if (siteIds.length === 0) return [];

    const inputOrder = new Map(siteIds.map((id, i) => [id, i]));
    const ordered = (sites: SiteWithTariffs[]) =>
        sites.sort((a, b) => (inputOrder.get(a.id) ?? 0) - (inputOrder.get(b.id) ?? 0));

    // Credentials and auth status can change outside this process. Never read or populate any cache.
    if (options?.includeTokens) return ordered(await loadSitesFromDB(siteIds, options));

    const now = Date.now();
    const requestCtx = getRequestContext();
    const results: SiteWithTariffs[] = [];
    const uncachedIds: string[] = [];
    for (const id of siteIds) {
        const reqCached = requestCtx.siteCache.get(id);
        if (reqCached && (!options?.includeJson || reqCached.json !== undefined)) {
            results.push(reqCached);
            continue;
        }
        const cached = siteCache.get(id);
        if (
            cached
            && cached.serviceBilling === serviceBillingReads()
            && cached.expires > now
            && cached.effectiveDate === formatSiteDate(new Date(now), cached.data.timezone)
            && (!options?.includeJson || cached.data.json !== undefined)
        ) {
            requestCtx.siteCache.set(id, cached.data);
            results.push(cached.data);
            continue;
        }
        uncachedIds.push(id);
    }

    if (uncachedIds.length > 0) {
        const canUseDataCache = !options?.includeJson && uncachedIds.length === 1;
        const fresh = canUseDataCache
            ? await loadSiteConfigCrossInstance(uncachedIds[0]).then(site => (site ? [site] : []))
            : await loadSitesFromDB(uncachedIds, options);
        for (const site of fresh) {
            siteCache.set(site.id, {
                data: site,
                serviceBilling: serviceBillingReads(),
                expires: now + CACHE_TTL_MS,
                effectiveDate: formatSiteDate(new Date(now), site.timezone),
            });
            requestCtx.siteCache.set(site.id, site);
            results.push(site);
        }
    }

    return ordered(results);
}

async function loadSiteConfigCrossInstance(siteId: string): Promise<SiteWithTariffs | undefined> {
    const loadEntry = async (): Promise<CrossInstanceSiteConfig | null> => {
        const rows = await loadSitesFromDB([siteId]);
        const site = rows[0];
        if (!site) return null;
        return { site, effectiveDate: formatSiteDate(new Date(), site.timezone) };
    };
    const namespace = serviceBillingReads() ? 'service-site-config' : 'site-config';
    function readEntry(day?: string) {
        const key = day ? [namespace + '-day', 'history-v2', siteId, day] : [namespace, 'history-v2', siteId];
        return unstable_cache(loadEntry, key, {
            tags: [siteConfigTag(siteId)],
            revalidate: SITE_CONFIG_REVALIDATE_SECONDS,
        })();
    }
    let loaded: CrossInstanceSiteConfig | null;
    try {
        loaded = await readEntry();
        if (loaded) {
            // `effectiveTariffIdSql` depends on the site's current local date.
            // Once site-local midnight passes, switch to a date-keyed entry so
            // scheduled tariff changes take effect immediately across all instances.
            const currentLocalDate = formatSiteDate(new Date(), loaded.site.timezone);
            if (loaded.effectiveDate !== currentLocalDate) {
                loaded = await readEntry(currentLocalDate);
            }
        }
    } catch (error) {
        if (!isNextCacheUnavailableError(error)) throw error;
        loaded = await loadEntry();
    }
    return loaded ? rehydrateSiteWithTariffs(loaded.site) : undefined;
}

/**
 * Keep the cached site entry warm across live-status writes: patch the live columns in place
 * instead of evicting, so the next request (for example iOS `today/refresh` or `bill-summary`
 * right after `power`) does not reload the whole Site + tariff tree.
 */
export function syncLiveFieldsInSiteCache(
    siteId: string,
    patch: Partial<Pick<SiteWithTariffs, 'last_live_claim_at' | 'last_live_refresh_at' | 'live_status_cache'>>,
): void {
    const cached = siteCache.get(siteId);
    if (!cached) return;
    cached.data = { ...cached.data, ...patch };
}

export function invalidateSiteConfig(siteId: string) {
    getRequestContext().siteCache.delete(siteId);
    siteCache.delete(siteId);
    revalidateSiteConfig(siteId);
}
