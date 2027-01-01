import type { TariffPeriod } from '@/lib/schedule';
import type { UsageData } from '@/lib/energy-repo';

export function cyclePeriods(cycle: readonly UsageData[], active: TariffPeriod | null, now: Date) {
    // Group/merge cycle entries by TOU name to support crossing seasons cleanly
    const groupedCycleMap = new Map<string, UsageData>();
    for (const u of cycle) {
        const name = u.touName ?? 'Unknown';
        let group = groupedCycleMap.get(name);
        if (!group) {
            group = {
                start: u.start,
                homeUsage: 0,
                gridUsage: 0,
                solarProduction: 0,
                batteryChange: 0,
                tariff: u.tariff,
                touName: name,
                buyRate: u.buyRate,
                sellRate: u.sellRate
            };
            groupedCycleMap.set(name, group);
        }
        group.homeUsage += u.homeUsage;
        group.gridUsage += u.gridUsage;
        group.solarProduction += u.solarProduction;
        group.batteryChange += u.batteryChange;
    }

    // Resolve current active rates to apply to grouped cycle data
    const currentRates = new Map<string, { buyRate: number; sellRate: number }>();
    if (active && active.season && active.season.schedules) {
        for (const s of active.season.schedules) {
            const name = s.name || 'Standard';
            if (!currentRates.has(name)) {
                currentRates.set(name, {
                    buyRate: s.buy_rate ?? active.season.buy_rate ?? 0,
                    sellRate: s.sell_rate ?? active.season.sell_rate ?? 0
                });
            }
        }
    }

    // Update grouped cycle entries with the current season's active rates if available
    for (const [name, group] of groupedCycleMap.entries()) {
        const rates = currentRates.get(name);
        if (rates) {
            group.buyRate = rates.buyRate;
            group.sellRate = rates.sellRate;
        }
    }

    // Convert back to array
    let groupedCycle = Array.from(groupedCycleMap.values());

    // Filter to only include periods in the current active season's schedules if active season is resolved
    if (active && active.season && active.season.schedules) {
        groupedCycle = groupedCycle.filter(u => currentRates.has(u.touName || 'Standard'));
    }

    // Periods the affordance widget prices against: the observed ones plus any
    // current-season period the cycle has yet to reach. Without this, a widget
    // opened before the first on-peak window of a cycle cannot show what the
    // load would cost on-peak — which is the comparison it exists to make.
    const pricingCycle: UsageData[] = [...groupedCycle];
    if (active && active.season && active.season.schedules) {
        const seen = new Set(groupedCycle.map(u => u.touName || 'Standard'));
        for (const [name, rates] of currentRates.entries()) {
            if (seen.has(name)) continue;
            pricingCycle.push({
                start: now,
                homeUsage: 0,
                gridUsage: 0,
                solarProduction: 0,
                batteryChange: 0,
                tariff: active.tariff,
                touName: name,
                buyRate: rates.buyRate,
                sellRate: rates.sellRate
            });
        }
    }

    return { groupedCycle, pricingCycle };
}
