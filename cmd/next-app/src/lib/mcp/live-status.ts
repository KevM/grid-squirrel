import type { OAuthAccessContext } from '@/lib/oauth/types';
import { refreshLiveStatus } from '@/lib/today-refresh';
import { liveStatusOutput } from './output-schemas';
import { errorResult, resolveToolSite, structuredResult, type McpToolResult } from './tool-context';

function finiteOrNull(watts: number | null | undefined, normalize: (w: number) => number): number | null {
    return typeof watts === 'number' && Number.isFinite(watts) ? normalize(watts) : null;
}

/** One signed Tesla power reading → two non-negative named watts, e.g. gridImportW / gridExportW. */
function splitFlow<P extends string, A extends string, B extends string>(
    prefix: P, positive: A, negative: B, watts: number | null | undefined,
): Record<`${P}${A}W` | `${P}${B}W`, number | null> {
    const w = typeof watts === 'number' && Number.isFinite(watts) ? watts : null;
    return {
        [`${prefix}${positive}W`]: w === null ? null : Math.max(w, 0),
        [`${prefix}${negative}W`]: w === null ? null : Math.max(-w, 0),
    } as Record<`${P}${A}W` | `${P}${B}W`, number | null>;
}

export async function handleGetLiveStatus(
    ctx: OAuthAccessContext,
    args: { site_id?: string },
): Promise<McpToolResult> {
    const target = resolveToolSite(ctx, args.site_id, 'usage:read');
    if (!target.ok) return errorResult(target.error);

    const live = await refreshLiveStatus(target.siteId, { liveOnly: true });
    if (live.status === 'site-not-found') {
        return errorResult('site_not_found');
    }
    if (!live.liveStatus) {
        return errorResult(`Live Powerwall status is temporarily unavailable (${live.status}).`);
    }

    return structuredResult(liveStatusOutput, {
        siteId: target.siteId,
        // A reading is returned only as fresh, cached, or the stored one after a failure.
        statusSource: live.status === 'refreshed' || live.status === 'cached' || live.status === 'connection-required'
            ? live.status
            : 'error',
        fetchedAt: live.fetchedAt ? new Date(live.fetchedAt).toISOString() : null,
        // Some installs report solar as negative (the web header shows |solar| too);
        // home use is never negative, so a stray reading floors at 0.
        solarPowerW: finiteOrNull(live.liveStatus.solar_power, Math.abs),
        loadPowerW: finiteOrNull(live.liveStatus.load_power, w => Math.max(w, 0)),
        // Tesla signs: grid_power > 0 imports, battery_power > 0 discharges. Split
        // into named directions so no caller has to know (stored history flips the battery sign).
        ...splitFlow('grid', 'Import', 'Export', live.liveStatus.grid_power),
        ...splitFlow('battery', 'Discharging', 'Charging', live.liveStatus.battery_power),
        batterySocPercent: live.liveStatus.percentage_charged ?? null,
        gridStatus: live.liveStatus.grid_status ?? null,
        stormModeActive: live.liveStatus.storm_mode_active ?? null,
    });
}
