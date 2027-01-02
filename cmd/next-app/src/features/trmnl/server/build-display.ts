import { aggregateUsageByTOU, buildTariffLookupMaps } from '@/features/billing/domain/usage-buckets';
import { sumTodayRows } from '@/lib/today-totals';
import { Schedule } from '@/lib/schedule';
import { computeLoadTiming } from '@/features/load-planning/domain/load-timing';
import { selectBatteryReading } from '@/features/trmnl/domain/battery-reading';
import { displayBill } from '@/features/trmnl/presentation/display-bill';
import { aggregateUsage } from '@/features/trmnl/domain/tou-aggregation';
import type { SiteWithTariffs } from '@/lib/db-types';
import type { EnergySiteLiveStatus } from '@/lib/tesla-fleet-contract';
import type { TrmnlComponentConfig } from '../domain/trmnl-component-config';
import type { RenderContext } from '../presentation/types';
import type { DisplayData } from './load-display';

export function buildDisplay(site: SiteWithTariffs, componentConfig: TrmnlComponentConfig, data: DisplayData, options: {
    nowMs: number;
    reconnectRequired: boolean;
    liveStatus?: EnergySiteLiveStatus;
    lastLiveRefreshAt: number;
}) {
    const { nowMs, reconnectRequired, liveStatus, lastLiveRefreshAt } = options;
    const { now, tz, start, cycleEnd, latestData, todayRaw, billing, allTariffVersions,
        allScheduleVersions, currencyCode, solarForecast } = data;
    const priorAggregates = billing.value;
    const billingAvailable = billing.status === 'complete';
    const schedule = new Schedule(site.tariffs, tz);

    // Load timing needs the per-TOU cycle UsageData. The rows and tariff
    // versions are already fetched above, so this aggregates in memory
    // instead of re-running the same queries via getUsageByTOU.
    const loadTimingCycle = componentConfig.showLoadTiming && billingAvailable
        ? aggregateUsageByTOU({
            siteId: site.id,
            start,
            priorAggregates,
            todayRaw,
            schedule,
            ...buildTariffLookupMaps(site.tariffs, allTariffVersions, allScheduleVersions),
        })
        : [];

    const aggregationStart = Date.now();
    const { tariffGroups, totalBillCost, seriesData, latestSeriesSoc } = aggregateUsage(
        site,
        priorAggregates,
        todayRaw,
        schedule,
        allTariffVersions,
        allScheduleVersions
    );
    const aggregationMs = Date.now() - aggregationStart;

    const todayTotals = sumTodayRows(todayRaw);

    const { currency, displayCost, costLabel } = displayBill(totalBillCost, currencyCode, billingAvailable);

    // Check for active period (needed for highlighting current TOU)
    const currentPeriod = schedule.getTariffPeriod(now);
    const currentTouName = currentPeriod?.schedule.name;

    const loadTimingActive = currentPeriod
        ? {
            name: currentPeriod.schedule.name ?? 'Unknown',
            buyRate: currentPeriod.schedule.buy_rate ?? 0,
            sellRate: currentPeriod.schedule.sell_rate ?? 0
        }
        : null;
    const loadTimingView = componentConfig.showLoadTiming && billingAvailable
        ? computeLoadTiming(schedule, loadTimingCycle, now, tz, loadTimingActive)
        : undefined;

    const { batterySoc, batteryStatus, liveStatusAgeMs, isSocStale } = selectBatteryReading({
        liveStatus, lastLiveRefreshAt, nowMs, latestData, latestSeriesSoc,
    });

    let displayName = site.name || 'Powerwall';
    if (process.env.VERCEL_ENV && process.env.VERCEL_ENV !== 'production') {
        displayName += ' (Preview)';
    }
    const timeString = now.toLocaleTimeString('en-US', {
        timeZone: tz,
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
    }).toLowerCase().replace(/\s+/g, '');
    displayName = `${displayName} @ ${timeString}`;

    const renderCtx: RenderContext = {
        siteName: displayName,
        connectionMessage: reconnectRequired ? 'Reconnect Tesla to update your data.' : undefined,
        dateRange: `${start.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', timeZone: tz })} - ${cycleEnd.toLocaleDateString('en-US', { month: 'numeric', day: 'numeric', timeZone: tz })}`,
        tariffGroups: billingAvailable ? tariffGroups : [],
        totalCost: totalBillCost,
        billingUnavailable: !billingAvailable,
        costLabel,
        displayCost,
        currency,
        currentTouName: currentTouName || undefined,
        batterySoc,
        batteryStatus,
        todayHome: todayTotals.homeKwh,
        todayGrid: todayTotals.gridNetKwh,
        todaySolar: todayTotals.solarKwh,
        seriesData,
        solarForecast,
        timezone: tz,
        componentConfig,
        loadTiming: loadTimingView
    };

    return { renderCtx, aggregationMs, liveStatusAgeMs, isSocStale, batterySoc };
}
