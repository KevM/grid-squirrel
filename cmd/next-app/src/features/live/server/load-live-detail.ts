import type { SiteWithTariffs } from '@/lib/db-types';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { readCurrentBilling } from '@/features/billing/server/current-billing-service';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { energyToAveragePower } from '@/lib/energy-utils';
import type { LatestStoredReadingSeed } from '@/features/live/presentation/live-detail-view';
import { loadAuthorizedSiteStoreData } from '@/features/site-state/server/load-site-store-initial';
import type { SiteStoreInitialData } from '@/features/site-state/site-store';
import { getSolarForecastForSite } from '@/features/solar/server/solar-forecast-service';
import { errorFields, logEvent } from '@/lib/observability';

export async function loadLiveDetail(site: SiteWithTariffs, scheduleBackground: (task: () => Promise<void>) => void) {
    const now = new Date();
    const holdRepo = new BatteryHoldRepo();

    const [initialStore, billingResult, activeHold, activeNotice, forecastResult] = await Promise.all([
        loadAuthorizedSiteStoreData(site.id),
        readCurrentBilling(site.id, { includeOutlook: false, includeLoadTimingTimeline: false })
            .catch((error: unknown) => {
                logEvent('warn', 'live.bill-summary-failed', { siteId: site.id, error: errorFields(error) });
                return null;
            }),
        holdRepo.getActiveHold(site.id),
        holdRepo.getLatestCancelledUnacked(site.id),
        // Cached forecast only: the page never waits on Open-Meteo.
        getSolarForecastForSite(site, {
            now,
            allowBlockingRefresh: false,
            scheduleBackground,
        }).catch((error: unknown) => {
            logEvent('warn', 'live.solar-forecast-failed', { siteId: site.id, error: errorFields(error) });
            return { status: 'none' as const };
        }),
    ]);

    const solarForecast = forecastResult.status === 'ready'
        ? { intervals: forecastResult.intervals, attribution: forecastResult.attribution }
        : null;

    const fallbackStore: SiteStoreInitialData = {
        site: {
            id: site.id,
            name: site.name,
            timezone: site.timezone || 'UTC',
            billingStartDay: site.billing_start_day || 1,
            sankeyRenderer: site.sankey_renderer ?? null,
        },
        tariffs: site.tariffs ?? [],
        priorCycle: null,
        today: null,
        todayEtag: null,
        yesterday: null,
        power: null,
    };

    const billSummarySeed = billingResult?.status === 'current' ? billingResult.summary : null;

    // For sites disconnected for >2 calendar days (today and yesterday both absent), fetch the
    // bounded latest-energy snapshot so the page retains its last timestamped reading without
    // adding any DB read on active sites.
    let latestStoredReading: LatestStoredReadingSeed | null = null;
    if (!initialStore?.today && !initialStore?.yesterday) {
        try {
            const latest = await createEnergyRepo(site.timezone || 'UTC').getLatestEnergyData(site.id, now);
            if (latest) {
                latestStoredReading = {
                    timestamp: latest.timestamp.toISOString(),
                    solarPower: energyToAveragePower(latest.solarPower),
                    loadPower: energyToAveragePower(latest.loadPower),
                    gridPower: energyToAveragePower(latest.gridPower),
                    batteryPower: energyToAveragePower(latest.batteryPower),
                    batterySoc: latest.batterySoc ?? null,
                };
            }
        } catch (error: unknown) {
            logEvent('warn', 'live.latest-reading-failed', { siteId: site.id, error: errorFields(error) });
        }
    }

    return {
        siteId: site.id,
        initialStore,
        fallbackStore,
        billSummarySeed,
        latestStoredReading,
        nowIso: now.toISOString(),
        batteryHold: activeHold ? {
            mode: activeHold.mode,
            target_reserve: activeHold.target_reserve,
            original_reserve: activeHold.original_reserve,
            created_at: activeHold.created_at.toISOString(),
            safety_expires_at: activeHold.safety_expires_at.toISOString(),
        } : null,
        batteryNotice: activeNotice ? { current: activeNotice.cancelled_observed_reserve ?? activeNotice.target_reserve } : null,
        solarForecast,
    };
}
