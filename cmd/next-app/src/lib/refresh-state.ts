import { isTeslaConnectionRequired } from './tesla-refresh-outcome';

/**
 * Per-site throttle state. Demand-driven refresh triggers go through this
 * module, so the same site can only be refreshed once per MIN_INTERVAL_MS no
 * matter how many callers ask.
 *
 * Backed by globalThis so HMR in dev doesn't reset the state between hot
 * reloads of this module.
 */
interface RefreshState {
    inFlight: boolean;
    lastRefreshAt: number;
    lastFailedAt: number;
    liveInFlight: boolean;
    lastLiveRefreshAt: number;
}

function getStateMap(): Map<string, RefreshState> {
    return ((globalThis as unknown as { __todayRefreshState?: Map<string, RefreshState> }).__todayRefreshState
        ??= new Map<string, RefreshState>());
}

export function getRefreshState(siteId: string): RefreshState {
    const map = getStateMap();
    let state = map.get(siteId);
    if (!state) {
        state = { inFlight: false, lastRefreshAt: 0, lastFailedAt: 0, liveInFlight: false, lastLiveRefreshAt: 0 };
        map.set(siteId, state);
    }
    return state;
}

export function refreshFailure(error: unknown) {
    return {
        status: isTeslaConnectionRequired(error) ? 'connection-required' as const : 'error' as const,
        errorMessage: error instanceof Error ? error.message : String(error),
    };
}
