import type { MobileLoadTimingWithTimeline } from '@/features/billing/domain/mobile-bill-summary';
import { readCurrentBillingWithSetup } from '@/features/billing/server/current-billing-service';
import type { OAuthAccessContext } from '@/lib/oauth/types';
import { getAppBaseUrl } from '@/lib/url-utils';
import { currentBillOutput, smartShiftOutlookOutput } from './output-schemas';
import { errorResult, resolveToolSite, structuredResult, type McpToolResult } from './tool-context';

type SiteArgs = { site_id?: string };

export function handleGetCurrentBill(ctx: OAuthAccessContext, args: SiteArgs) {
    return billingTool(ctx, args, 'bill');
}

export function handleGetSmartShiftOutlook(ctx: OAuthAccessContext, args: SiteArgs) {
    return billingTool(ctx, args, 'outlook');
}

async function billingTool(ctx: OAuthAccessContext, args: SiteArgs, view: 'bill' | 'outlook'): Promise<McpToolResult> {
    const target = resolveToolSite(ctx, args.site_id, 'billing:read');
    if (!target.ok) return errorResult(target.error);
    const billing = await readCurrentBillingWithSetup(target.siteId, view === 'outlook'
        ? { refreshStale: true, includeOutlook: true, includeLoadTimingTimeline: true }
        : { refreshStale: true, includeLoadTimingTimeline: false });
    if (billing.status === 'not-found') return errorResult('site_not_found');
    if (billing.status !== 'current') {
        return errorResult(view === 'bill' ? 'Unable to load current bill.' : 'Unable to load Smart Shift outlook.');
    }
    const { summary, setup } = billing;
    const common = {
        siteId: target.siteId,
        siteName: summary.site.name,
        timezone: summary.site.timezone,
        energyDataThrough: summary.sources.energyDataThrough,
        ...(setup.hasTariff && setup.billingDayConfirmed ? {} : {
            setupNotice: {
                missingTariff: !setup.hasTariff,
                missingBillingStartDay: !setup.billingDayConfirmed,
                message: 'Complete your rate plan and billing start day in Grid Squirrel Settings for accurate bill and Smart Shift calculations.',
                settingsUrl: `${getAppBaseUrl()}/site/${encodeURIComponent(target.siteId)}/settings`,
            },
        }),
    };
    if (view === 'bill') return structuredResult(currentBillOutput, {
        ...common,
        currentBill: summary.currentBill,
        loadTiming: summary.loadTiming ?? null,
    });
    return structuredResult(smartShiftOutlookOutput, {
        ...common,
        loadTiming: (summary.loadTiming as MobileLoadTimingWithTimeline | null | undefined) ?? null,
        upcomingRateTimeline: summary.outlook?.tariffTimeline ?? [],
    });
}
