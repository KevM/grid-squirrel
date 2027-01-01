import { SiteRefreshRepo } from '@/lib/site-refresh-repo';
import { readBillingAvailability } from '@/features/billing/server/billing-availability';
import { createEnergyRepo } from '@/lib/energy-repo-factory';
import { getCurrentCycleStart, getNextCycleStart } from '@/features/billing/domain/billing-cycle';
import { TariffRepo } from '@/features/rate-plans/server/tariff-repo';
import { addDaysInSiteTimezone, getSiteMidnight } from '@/lib/date-utils';
import { getSolarForecastForSite } from '@/features/solar/server/solar-forecast-service';
import { buildTodayForecast } from '@/lib/today-chart-forecast';
import { errorFields, logEvent } from '@/lib/observability';
import type { SiteRepo } from '@/lib/site-repo';
import type { SiteWithTariffs } from '@/lib/db-types';
import type { after } from 'next/server';

async function timed<T>(read: () => Promise<T>) {
    const start = Date.now();
    const value = await read();
    return { value, ms: Date.now() - start };
}

/** Start independent stored reads together. Never wait for a provider refresh here. */
export async function loadDisplay(
    site: SiteWithTariffs, siteRepo: SiteRepo, now: Date, showChart: boolean, scheduleBackground: typeof after,
) {
    const tz = site.timezone || 'UTC';
    const start = getCurrentCycleStart(site.billing_start_day || 1, now, site.timezone);
    const cycleEnd = getNextCycleStart(site.billing_start_day || 1, start, site.timezone);
    const repo = createEnergyRepo(tz);
    const todayStart = getSiteMidnight(now, tz);
    const tariffRepo = new TariffRepo();
    const [latest, cycle, today, allTariffVersions, allScheduleVersions, currencyCode, liveState, forecastResult] = await Promise.all([
        timed(() => repo.getLatestEnergyData(site.id)),
        timed(() => readBillingAvailability(() => repo.getCycleAggregates(site.id, start, todayStart), [])),
        timed(() => repo.getRawEnergyData(site.id, todayStart, now)),
        tariffRepo.getTariffsForSite(site.id),
        tariffRepo.getSchedulesForSite(site.id),
        siteRepo.getSiteCurrencyCode(site.id),
        new SiteRefreshRepo().getLiveRefreshState(site.id),
        showChart ? getSolarForecastForSite(site, { now, allowBlockingRefresh: false, scheduleBackground })
            .catch((error: unknown) => {
                logEvent('warn', 'trmnl.solar-forecast-failed', errorFields(error));
                return { status: 'none' as const };
            }) : undefined,
    ]);
    const todayForecast = forecastResult?.status === 'ready'
        ? buildTodayForecast(forecastResult.intervals, todayStart, addDaysInSiteTimezone(todayStart, 1, tz), now)
        : null;
    const solarForecast = todayForecast && forecastResult?.status === 'ready'
        ? { ...todayForecast, todayStart, now, attribution: forecastResult.attribution }
        : undefined;
    return {
        now, tz, start, cycleEnd, allTariffVersions, allScheduleVersions, currencyCode, liveState, solarForecast,
        latestData: latest.value, billing: cycle.value, todayRaw: today.value,
        dbLatestMs: latest.ms, dbCycleMs: cycle.ms, dbTodayMs: today.ms,
    };
}

export type DisplayData = Awaited<ReturnType<typeof loadDisplay>>;
