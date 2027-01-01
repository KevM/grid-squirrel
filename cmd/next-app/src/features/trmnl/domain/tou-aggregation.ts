import type { TariffGroup } from '../contracts/usage';
import type { SiteWithTariffs, EnergyData, Tariff, TariffSchedule } from '@/lib/db-types';
import type { CycleAggregateRow } from '@/features/billing/domain/usage-types';
import type { Schedule } from '@/lib/schedule';
import { buildTariffLookupMaps, usageBuckets } from '@/features/billing/domain/usage-buckets';

export interface TouAggregationResult {
    tariffGroups: TariffGroup[];
    totalBillCost: number;
    seriesData: EnergyData[];
    latestSeriesSoc: { value: number; timestamp: Date } | null;
}

function getTouLabel(name: string): string {
    return (name || 'Standard')
        .replace(/_/g, ' ')
        .toLowerCase()
        .replace(/\b\w/g, c => c.toUpperCase())
        .replace(/ /g, '-');
}


export function aggregateUsage(
    site: SiteWithTariffs,
    priorAggregates: CycleAggregateRow[],
    todayRaw: EnergyData[],
    schedule: Schedule,
    // Tariff/schedule rows from ALL versions (including is_current = false).
    // EnergyData rows keep the ids they were imported under, so without these
    // a mid-cycle tariff version bump makes pre-change days resolve to
    // 'Unknown' at $0. Mirrors EnergyRepo.getUsageByTOU.
    historicalTariffs: Tariff[] = [],
    historicalSchedules: TariffSchedule[] = []
): TouAggregationResult {
    const seriesData = todayRaw.slice();
    let latestSeriesSoc: TouAggregationResult['latestSeriesSoc'] = null;
    for (const row of seriesData) {
        if (typeof row.battery_soc === 'number') {
            latestSeriesSoc = { value: row.battery_soc, timestamp: row.timestamp };
        }
    }
    if (!site.tariffs.length) return { tariffGroups: [], totalBillCost: 0, seriesData, latestSeriesSoc };

    const usage = usageBuckets({
        siteId: site.id, priorAggregates, todayRaw, schedule,
        ...buildTariffLookupMaps(site.tariffs, historicalTariffs, historicalSchedules, 'embedded'),
    }, 'version', site.tariffs[0]);
    const tariffGroupsMap = new Map<string, TariffGroup>();
    let totalBillCost = 0;
    for (const data of usage) {
        totalBillCost += data.cost;
        let group = tariffGroupsMap.get(data.tariffName);
        if (!group) {
            group = { tariffId: data.tariff.id, tariffName: data.tariffName, periods: [] };
            tariffGroupsMap.set(data.tariffName, group);
        }

        let period = group.periods.find(p => p.touName === data.touName);
        if (!period) {
            period = {
                touName: data.touName,
                label: getTouLabel(data.touName),
                home: 0,
                grid: 0,
                solar: 0,
                battery: 0,
                cost: 0
            };
            group.periods.push(period);
        }

        period.home += data.homeUsage;
        period.grid += data.gridUsage;
        period.solar += data.solarProduction;
        period.battery += data.batteryChange;
        period.cost += data.cost;
    }

    return {
        tariffGroups: Array.from(tariffGroupsMap.values()),
        totalBillCost,
        seriesData,
        latestSeriesSoc
    };
}
