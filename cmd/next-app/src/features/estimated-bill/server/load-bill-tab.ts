import type { BillOutlookViewModel } from '@/features/billing/contracts';
import { canProjectBill } from '@/features/billing/domain/can-project-bill';
import { loadBillOutlookViewModel } from '@/features/billing/server/bill-outlook-service';
import { loadHouseholdPatternForSite } from '@/features/load-planning/server/household-pattern-service';
import { summarizeBillUsage } from '@/features/billing/domain/mobile-bill-summary';
import { MOBILE_DASHBOARD_CONTRACT_VERSION, type MobileBillSummary } from '@/lib/mobile-dashboard-contract';
import { getSolarForecastForSite } from '@/features/solar/server/solar-forecast-service';
import type { EnergySiteInfo } from '@/lib/tesla-client';
import { getEvCalendarForecastForSite } from '@/features/ev-calendar/server/ev-calendar-forecast-service';
import type { EvCalendarForecastDTO } from '@/features/ev-calendar/contracts/forecast';
import { pricePreviewBill } from '@/features/billing/server/bill-pricing-wasm';
import { logEvent } from '@/lib/observability';
import type { SitePageDataResult } from '@/lib/site-service';

type BillTabData = Pick<Extract<SitePageDataResult, { status: 'ready' }>,
    'site' | 'usage' | 'isCurrentPeriod' | 'outlook' | 'billingStatus' | 'start' | 'end'
>;

export async function loadBillTab(
    { site, usage, isCurrentPeriod, outlook, billingStatus, start, end }: BillTabData,
    { billPricing, getMemberId, scheduleBackground }: {
        billPricing?: string;
        getMemberId: () => Promise<string | undefined>;
        scheduleBackground: (fn: () => Promise<void>) => void;
    },
) {
    const pricedUsage = await pricePreviewBill(usage ?? [], billPricing);
    let outlookModel: BillOutlookViewModel | null = null;
    let plannedEvForecast: EvCalendarForecastDTO | null = null;
    if (isCurrentPeriod && (outlook || billingStatus === 'incomplete-attribution')) {
        const siteJson = site.json as EnergySiteInfo | null;
        const currencyCode = siteJson?.tariff_content_v2?.currency || 'USD';
        const { estimatedCost, periods } = summarizeBillUsage(pricedUsage);
        const now = new Date();
        const summary: MobileBillSummary = {
            version: MOBILE_DASHBOARD_CONTRACT_VERSION,
            site: { id: site.id, name: site.name, timezone: site.timezone },
            currentBill: {
                status: billingStatus ?? 'complete',
                estimatedCost,
                currency: currencyCode,
                cycleStart: start.toISOString(),
                cycleEnd: end.toISOString(),
                periods,
            },
            outlook: outlook ?? null,
            sources: {
                calculatedAt: now.toISOString(),
                energyDataThrough: outlook?.observedThrough ?? null,
            },
        };
        const solarForecastPromise = getSolarForecastForSite(site, {
            now,
            allowBlockingRefresh: false,
            scheduleBackground,
        }).catch(() => {
            logEvent('warn', 'site.forecast.failed', { siteId: site.id });
            return { status: 'none' as const };
        });
        const householdPatternPromise = canProjectBill(billingStatus, outlook)
            ? loadHouseholdPatternForSite({ id: site.id, timezone: site.timezone }, now)
            : undefined;
        if (householdPatternPromise) {
            // Observe rejections so an earlier failure before loadBillOutlookViewModel cannot become unhandled.
            void householdPatternPromise.catch(() => undefined);
        }
        const [solarForecastResult, loadedEvForecast] = await Promise.all([
            solarForecastPromise,
            getEvCalendarForecastForSite(site.id, {
                memberId: await getMemberId(),
                site,
                syncIfStale: false,
                includeChargeDetection: false,
                solarForecast: solarForecastPromise,
                householdPattern: householdPatternPromise,
                now,
                scheduleBackground,
            }).catch(() => null),
        ]);
        plannedEvForecast = loadedEvForecast;
        const solarForecast = solarForecastResult.status === 'ready'
            ? { intervals: solarForecastResult.intervals, attribution: solarForecastResult.attribution }
            : null;
        outlookModel = await loadBillOutlookViewModel({
            site: { id: site.id, name: site.name, timezone: site.timezone },
            summary,
            solarForecast,
            householdPattern: householdPatternPromise,
            now,
        });
    }
    return { pricedUsage, outlookModel, plannedEvForecast };
}
