import type { OAuthAccessContext } from '@/lib/oauth/types';
import { SiteRepo } from '@/lib/site-repo';
import { billingSetup } from '@/features/billing/domain/billing-setup';
import { listHomesOutput } from './output-schemas';
import { errorResult, hasScope, structuredResult, type McpToolResult } from './tool-context';

export { resolveTargetSiteId, type McpToolResult } from './tool-context';
export { handleGetLiveStatus } from './live-status';
export { handleGetDailyUsage } from './daily-usage';
export { handleGetCurrentBill, handleGetSmartShiftOutlook } from './billing-tools';

export async function handleListHomes(ctx: OAuthAccessContext): Promise<McpToolResult> {
    if (!hasScope(ctx, 'billing:read') && !hasScope(ctx, 'usage:read')) {
        return errorResult('insufficient_scope: requires billing:read or usage:read');
    }
    const loaded = await new SiteRepo().getSitesWithTariffs(ctx.authorizedSiteIds);
    const byId = new Map(loaded.map(site => [site.id, site]));
    const sites = ctx.authorizedSiteIds.map(id => byId.get(id)).filter(site => site !== undefined);
    return structuredResult(listHomesOutput, {
        homes: sites.map(site => ({
            siteId: site.id,
            name: site.name,
            utility: site.utility?.trim() || null,
            timezone: site.timezone,
            billingStartDay: site.billing_start_day ?? 1,
            setupStatus: billingSetup(site),
        })),
    });
}
