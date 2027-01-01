export const TRMNL_POLL_INTERVAL_MS = 15 * 60 * 1000;
const READINGS_DELAYED_MS = 4 * TRMNL_POLL_INTERVAL_MS;

// An import can finish between the latest-row and chart reads. Only energy intervals count.
export function displayFreshness(latest: Date | undefined, rows: readonly { timestamp: Date }[], nowMs: number) {
    let readingMs = latest?.getTime() ?? NaN;
    if (readingMs > nowMs) readingMs = NaN;
    for (const row of rows) {
        const ms = row.timestamp.getTime();
        if (ms <= nowMs && (!Number.isFinite(readingMs) || ms > readingMs)) readingMs = ms;
    }
    if (!Number.isFinite(readingMs)) return { reading: undefined, ageMinutes: 'none', delayed: true };
    const age = nowMs - readingMs;
    return { reading: new Date(readingMs), ageMinutes: (age / 60000).toFixed(1), delayed: age >= READINGS_DELAYED_MS };
}

const LIVE_STATUS_CACHE_TTL_MS = 16 * 60 * 1000;

export function liveCache<T>(status: T | null | undefined, refreshedAt: number | string | undefined, nowMs: number) {
    const lastLiveRefreshAt = status ? Number(refreshedAt || 0) : 0;
    const age = nowMs - lastLiveRefreshAt;
    const liveStatus = status && age >= 0 && age < LIVE_STATUS_CACHE_TTL_MS ? status : undefined;
    return { lastLiveRefreshAt, liveStatus };
}
