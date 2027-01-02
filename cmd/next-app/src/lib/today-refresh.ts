import { SiteRefreshRepo } from '@/lib/site-refresh-repo';
import { getRefreshState, refreshFailure } from './refresh-state';
import { withIoDeadline, ioSignal, checkIoDeadline } from './io-deadline';
import { Importer } from './importer';
import { SiteRepo } from './site-repo';
import { createEnergyRepo } from './energy-repo-factory';
import { withImportLock } from './import-lock';
import { createTeslaClientForSite } from './tesla-client-factory';
import { nextSampleDueAt } from './tesla-sample-timing';

export { refreshLiveStatus, type RefreshLiveStatusOptions, type RefreshLiveStatusResult } from './live-status-refresh';

export const REFRESH_MIN_INTERVAL_MS = 60 * 1000; // 1 minute: matches Tesla's 5-min data rate, leaves headroom.
const FORCED_REFRESH_MIN_INTERVAL_MS = 15 * 1000; // Repeated pulls may not fetch Tesla's history without limit.
const REFRESH_FAILURE_BACKOFF_MS = 5 * 60 * 1000; // Longest wait after a failure; a shorter caller interval wins.
const TESLA_FETCH_TIMEOUT_MS = 8 * 1000;   // bound the await so the page never hangs on a slow Tesla.

export interface RefreshTodayOptions {
    signal?: AbortSignal;
    minIntervalMs?: number;
    timeoutMs?: number;
    /**
     * A person asked: fetch even when the next 5-minute sample is not due yet (see
     * `nextSampleDueAt`) and replace `minIntervalMs` with a short floor. A running
     * import still wins: the import lock is never taken from its holder.
     */
    force?: boolean;
    /** Explicit mobile refresh can drop the timing floor while still using the lease. */
    skipCooldown?: boolean;
}

export interface RefreshTodayResult {
    /** `not-due`: Tesla cannot have a sample newer than the latest stored one yet. */
    status: 'persisted' | 'no-new-rows' | 'not-due' | 'throttled' | 'in-flight' | 'connection-required' | 'no-tokens' | 'error';
    rowsPersisted?: number;
    errorMessage?: string;
}

/**
 * Fetch today's data from Tesla and persist any rows newer than what we
 * already have. Throttled per-site; safe to call from multiple places.
 * Latched to Tesla's data: at most one history fetch per new 5-minute sample,
 * once it is due after the latest stored one. The import lock still collapses
 * concurrent callers (across instances) to one fetch.
 * Never throws — returns a status describing what happened so callers can log.
 */
export async function refreshTodayData(
    siteId: string,
    options: RefreshTodayOptions = {}
): Promise<RefreshTodayResult> {
    return withIoDeadline(options.timeoutMs ?? TESLA_FETCH_TIMEOUT_MS,
        () => refreshTodayDataWithinDeadline(siteId, options), options.signal ?? ioSignal())
        .catch(refreshFailure);
}

async function refreshTodayDataWithinDeadline(siteId: string, options: RefreshTodayOptions): Promise<RefreshTodayResult> {
    checkIoDeadline();
    const state = getRefreshState(siteId);

    const callerIntervalMs = options.minIntervalMs ?? REFRESH_MIN_INTERVAL_MS;
    const minIntervalMs = options.force
        ? options.skipCooldown ? 0 : FORCED_REFRESH_MIN_INTERVAL_MS
        : callerIntervalMs;

    if (state.inFlight) return { status: 'in-flight' };
    const now = Date.now();
    const throttled = options.force
        ? now - Math.max(state.lastRefreshAt, state.lastFailedAt) < minIntervalMs
        : now - state.lastRefreshAt < minIntervalMs
            || now - state.lastFailedAt < Math.min(minIntervalMs, REFRESH_FAILURE_BACKOFF_MS);
    if (throttled) {
        return { status: 'throttled' };
    }

    // Cached site. The latest stored sample decides the latch
    // and whether yesterday's tail (after the last pre-midnight refresh) is missing.
    const refreshRepo = new SiteRefreshRepo();
    const site = await new SiteRepo().getSite(siteId);
    if (!site) return { status: 'no-new-rows' };
    const latest = await createEnergyRepo(site.timezone).getLatestEnergyData(siteId);
    checkIoDeadline();
    // Labels are absolute, so midnight needs no special case: yesterday's 23:55
    // sample is due at 00:02 and that fetch also covers yesterday's tail.
    if (!options.force && latest && now < +nextSampleDueAt(latest.timestamp)) return { status: 'not-due' };

    const client = await createTeslaClientForSite(siteId);
    if (!client) {
        return { status: 'no-tokens' };
    }

    const lockResult = await withImportLock<RefreshTodayResult>(
        refreshRepo,
        {
            siteId,
            lockDurationMs: 60000,
            minIntervalMs,
            logLabel: 'TodayRefresh',
            restoreLastImportOn: ({ status }) => status === 'error' || status === 'connection-required',
        },
        async (): Promise<RefreshTodayResult> => {
            const previousRefreshAt = state.lastRefreshAt;
            state.inFlight = true;
            state.lastRefreshAt = Date.now();

            try {
                const importer = new Importer(client);
                const { rowsPersisted } = await importer.refreshTodayRecords(siteId, latest?.timestamp ?? null);
                if (rowsPersisted === 0) return { status: 'no-new-rows' };
                return { status: 'persisted', rowsPersisted };
            } catch (error) {
                state.lastRefreshAt = previousRefreshAt;
                state.lastFailedAt = Date.now();
                return refreshFailure(error);
            } finally {
                state.inFlight = false;
            }
        }
    );

    if (lockResult.status === 'not-acquired') {
        const status = await refreshRepo.getImportStatus(siteId);
        if (status.isImporting) {
            return { status: 'in-flight' };
        }
        return { status: 'throttled' };
    }

    return lockResult.value;
}
