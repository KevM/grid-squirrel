import type { EnergyData, Tariff, TariffSchedule, TariffSeason } from '@/lib/db-types';
import type { CycleAggregateRow, UsageData } from '@/features/billing/domain/usage-types';
import type { Schedule } from '@/lib/schedule';
import { priceBillUsage } from './bill-pricing';

export interface UsageByTOUAggregationInputs {
    siteId: string;
    start: Date;
    priorAggregates: CycleAggregateRow[];
    todayRaw: EnergyData[];
    schedule: Schedule;
    tariffMap: Map<number, Tariff>;
    scheduleMap: Map<number, TariffSchedule>;
}

/** Imported rows retain historical IDs. The display prefers the embedded schedule on collisions. */
export function buildTariffLookupMaps(
    current: Tariff[], versions: Tariff[], schedules: TariffSchedule[], prefer: 'stored' | 'embedded' = 'stored',
) {
    const tariffMap = new Map(versions.map(t => [t.id, t]));
    const scheduleMap = new Map(schedules.map(s => [s.id, s]));
    for (const tariff of current) {
        tariffMap.set(tariff.id, tariff);
        for (const season of tariff.seasons ?? []) {
            for (const entry of season.schedules ?? []) {
                if (prefer === 'embedded' || !scheduleMap.has(entry.id)) scheduleMap.set(entry.id, entry);
            }
        }
    }
    return { tariffMap, scheduleMap };
}

type Bucket = Required<Omit<UsageData, 'start'>> & { tariffName: string };

export function usageBuckets(
    inputs: Omit<UsageByTOUAggregationInputs, 'start'>,
    grouping: 'name' | 'version',
    fallback?: Tariff,
) {
    const { siteId, schedule, tariffMap, scheduleMap } = inputs;
    const buckets = new Map<string, Bucket>();

    function add(row: CycleAggregateRow | EnergyData, resolved?: Tariff, entry?: TariffSchedule, season?: TariffSeason) {
        const tariffName = resolved?.name || 'Unknown';
        const tariff = resolved ?? fallback ?? { id: row.tariff_id, site_id: siteId, name: tariffName, updated: new Date() };
        const touName = entry ? entry.name || 'Standard' : 'Unknown';
        const buyRate = entry?.buy_rate ?? season?.buy_rate ?? 0;
        const sellRate = entry?.sell_rate ?? season?.sell_rate ?? 0;
        const key = JSON.stringify([grouping === 'name' ? tariffName : tariff.id, touName, buyRate, sellRate]);
        let bucket = buckets.get(key);
        if (!bucket) {
            bucket = {
                tariff, tariffName, touName, buyRate, sellRate, cost: 0,
                homeUsage: 0, gridUsage: 0, solarProduction: 0, batteryChange: 0,
            };
            buckets.set(key, bucket);
        }
        bucket.homeUsage += row.load_power;
        bucket.gridUsage += row.grid_power;
        bucket.solarProduction += row.solar_power;
        bucket.batteryChange += row.battery_power;
    }

    for (const row of inputs.priorAggregates) {
        const tariff = tariffMap.get(row.tariff_id);
        if (row.tariff_schedule_id != null) {
            const entry = scheduleMap.get(row.tariff_schedule_id);
            const season = entry ? tariff?.seasons?.find(s => s.id === entry.season_id) : undefined;
            add(row, tariff, entry, season);
        } else {
            // Only legacy days without a schedule ID use the midday period.
            const period = schedule.getTariffPeriod(new Date(+row.day + 12 * 3600_000));
            add(row, tariff, period?.schedule, period?.season);
        }
    }
    for (const row of inputs.todayRaw) {
        const period = schedule.getTariffPeriod(row.timestamp);
        add(row, period?.tariff ?? tariffMap.get(row.tariff_id), period?.schedule, period?.season);
    }
    const usage = Array.from(buckets.values());
    priceBillUsage(usage);
    return usage;
}

export function aggregateUsageByTOU(inputs: UsageByTOUAggregationInputs): UsageData[] {
    return usageBuckets(inputs, 'name').map(({ tariff, touName, buyRate, sellRate, cost, homeUsage,
        gridUsage, solarProduction, batteryChange }) => ({
        start: inputs.start, tariff, touName, buyRate, sellRate, cost, homeUsage, gridUsage, solarProduction, batteryChange,
    }));
}
