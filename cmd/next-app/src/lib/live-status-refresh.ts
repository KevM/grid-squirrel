import { SiteRefreshRepo } from './site-refresh-repo';
import { requiresTeslaReconnect } from './tesla-refresh-outcome';
import { withIoDeadline } from './io-deadline';
import type { EnergySiteLiveStatus } from './tesla-fleet-contract';
import { createTeslaClientForSite, getSiteConnectionTokens } from './tesla-client-factory';
import { getRefreshState, refreshFailure } from './refresh-state';

const LIVE_STATUS_CACHE_TTL_MS = 16 * 60 * 1000;
const LIVE_STATUS_REFRESH_MIN_INTERVAL_MS = 14 * 60 * 1000;
const TESLA_LIVE_TIMEOUT_MS = 3000;

async function withTimeout<T>(work: () => Promise<T>, ms: number, label: string): Promise<T> {
    try {
        return await withIoDeadline(ms, work);
    } catch (error) {
        if (error instanceof Error && error.message === 'I/O deadline exceeded') {
            throw new Error(`${label}_timeout`);
        }
        throw error;
    }
}

export interface RefreshLiveStatusOptions {
    /** Foreground power does not need site metadata or tariff rows. */
    liveOnly?: boolean;
    cacheTtlMs?: number;
    minIntervalMs?: number;
    timeoutMs?: number;
    force?: boolean;
    useCached?: boolean;
}

export interface RefreshLiveStatusResult {
    status: 'refreshed' | 'cached' | 'in-flight' | 'throttled' | 'connection-required' | 'no-tokens' | 'site-not-found' | 'error';
    liveStatus?: EnergySiteLiveStatus;
    fetchedAt?: number;
    errorMessage?: string;
}

function readLiveStatus(value: unknown): EnergySiteLiveStatus | undefined {
    if (value && typeof value === 'object') {
        return value as EnergySiteLiveStatus;
    }
    return undefined;
}

function readFetchedAt(value: unknown): number | undefined {
    if (typeof value === 'number' && Number.isFinite(value)) {
        return value;
    }
    if (typeof value === 'string') {
        const parsed = Number(value);
        return Number.isFinite(parsed) ? parsed : undefined;
    }
    return undefined;
}

export async function refreshLiveStatus(
    siteId: string,
    options: RefreshLiveStatusOptions = {}
): Promise<RefreshLiveStatusResult> {
    const refreshRepo = new SiteRefreshRepo();
    // The stored reading, kept for a transient failure (e.g. a refresh backoff)
    // so routes degrade to it instead of failing.
    let fallback: Pick<RefreshLiveStatusResult, 'liveStatus' | 'fetchedAt'> = {};

    try {
        const site = await refreshRepo.getLiveRefreshState(siteId);
        if (!site) {
            return { status: 'site-not-found' };
        }

        const now = Date.now();
        const cacheTtlMs = options.cacheTtlMs ?? LIVE_STATUS_CACHE_TTL_MS;
        const minIntervalMs = options.minIntervalMs ?? options.cacheTtlMs ?? LIVE_STATUS_REFRESH_MIN_INTERVAL_MS;
        const cachedStatus = readLiveStatus(site.live_status_cache);
        const fetchedAt = readFetchedAt(site.last_live_refresh_at);
        const useCached = options.useCached ?? true;
        if (cachedStatus && useCached) fallback = { liveStatus: cachedStatus, fetchedAt };
        // A cached reading is not evidence the connection is healthy: clients
        // clear their reconnect prompt on success. Keep the stored reading for
        // callers that render it, but report the connection state.
        const cached = cachedStatus && useCached ? async (): Promise<RefreshLiveStatusResult> => {
            const connection = await getSiteConnectionTokens(siteId);
            const reconnect = !connection?.refresh_token || connection.is_active === false || requiresTeslaReconnect(connection);
            return { status: reconnect ? 'connection-required' : 'cached', liveStatus: cachedStatus, fetchedAt };
        } : undefined;

        if (cached && options.force !== true && fetchedAt && now - fetchedAt < cacheTtlMs) {
            return cached();
        }

        const state = getRefreshState(siteId);
        if (state.liveInFlight) {
            // Serve the stale cache rather than a liveStatus-less result: multiple
            // components poll the same site concurrently and callers treat a
            // missing liveStatus as a hard failure (HTTP 500).
            return cached?.() ?? { status: 'in-flight' };
        }

        if (
            options.force !== true
            && state.lastLiveRefreshAt > 0
            && now - state.lastLiveRefreshAt < minIntervalMs
        ) {
            return cached?.() ?? { status: 'throttled' };
        }

        state.liveInFlight = true;

        try {
            const client = await createTeslaClientForSite(siteId);
            if (!client) {
                return { status: 'no-tokens' };
            }

            // Cross-instance guard: in-process state above doesn't span
            // serverless instances, so claim the refresh via an atomic
            // conditional UPDATE before making the billable Tesla call.
            // force callers skip it — they explicitly want a fresh fetch.
            const claimMs = Date.now();
            if (options.force !== true) {
                const claimed = await refreshRepo.claimLiveRefresh(siteId, claimMs, minIntervalMs);
                if (!claimed) {
                    return cached?.() ?? { status: 'throttled' };
                }
            }

            try {
                const timeoutMs = options.timeoutMs ?? TESLA_LIVE_TIMEOUT_MS;
                const liveStatus = await withTimeout(() => client.getLiveStatus(siteId), timeoutMs, 'tesla_live');
                const refreshedAt = Date.now();
                state.lastLiveRefreshAt = refreshedAt;

                await refreshRepo.updateLiveStatusCache(siteId, liveStatus, refreshedAt);

                return { status: 'refreshed', liveStatus, fetchedAt: refreshedAt };
            } catch (fetchError) {
                // Give the claim back so the next caller can retry immediately
                // instead of waiting out minIntervalMs on a failure.
                if (options.force !== true) {
                    await refreshRepo.releaseLiveRefreshClaim(siteId, claimMs, fetchedAt ?? null);
                }
                throw fetchError;
            }
        } finally {
            state.liveInFlight = false;
        }
    } catch (error) {
        const failure = refreshFailure(error);
        return failure.status === 'connection-required' ? failure : { ...failure, ...fallback };
    }
}
