const SOC_STALE_AFTER_MS = 20 * 60 * 1000;

// Both the provider timestamp and the local refresh must be recent.
// Historical samples can supply a percentage but never a live power direction.
export function selectBatteryReading({
    liveStatus, lastLiveRefreshAt, nowMs, latestData, latestSeriesSoc,
}: {
    liveStatus?: { timestamp?: string | null; percentage_charged?: number | null; battery_power?: number | null };
    lastLiveRefreshAt: number;
    nowMs: number;
    latestData: { timestamp: Date; batterySoc: number | null } | null;
    latestSeriesSoc: { timestamp: Date; value: number } | null;
}) {
    const sourceTime = liveStatus?.timestamp ? Date.parse(liveStatus.timestamp) : NaN;
    const liveStatusAgeMs = lastLiveRefreshAt > 0 && lastLiveRefreshAt <= nowMs
        && Number.isFinite(sourceTime) && sourceTime <= nowMs
        ? nowMs - Math.min(lastLiveRefreshAt, sourceTime) : null;
    const isSocStale = liveStatusAgeMs === null || liveStatusAgeMs > SOC_STALE_AFTER_MS;
    function recentValue(timestamp?: Date, value?: number | null) {
        if (!timestamp || typeof value !== 'number') return null;
        const age = nowMs - timestamp.getTime();
        return age >= 0 && age <= SOC_STALE_AFTER_MS ? value : null;
    }

    const freshLive = isSocStale ? undefined : liveStatus;
    const power = freshLive?.battery_power ?? 0;
    const batteryStatus = power < -50 ? 'charging' : power > 50 ? 'discharging' : 'idle';
    const liveSoc = freshLive?.percentage_charged;
    const batterySoc = typeof liveSoc === 'number' ? liveSoc
        : recentValue(latestData?.timestamp, latestData?.batterySoc)
            ?? recentValue(latestSeriesSoc?.timestamp, latestSeriesSoc?.value);
    return { batterySoc, batteryStatus, liveStatusAgeMs, isSocStale } as const;
}
