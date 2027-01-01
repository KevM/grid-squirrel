import { expect, it } from 'vitest';
import { Schedule } from '@/lib/schedule';
import { buildTariffLookupMaps, usageBuckets } from './usage-buckets';

const entry = {
    id: 7, season_id: 5, name: 'Day', buy_rate: 0.2, sell_rate: 0.1,
    from_day_of_week: 0, to_day_of_week: 6, from_hour: 0, from_minute: 0, to_hour: 23, to_minute: 59,
};
const tariff = {
    id: 1, name: 'Home', site_id: 'test', updated: new Date(0),
    seasons: [{ id: 5, name: 'Annual', tariff_id: 1, from_month: 1, from_day: 1, to_month: 12,
        to_day: 31, buy_rate: 0.3, sell_rate: 0.1, schedules: [entry] }],
};

it('prefers stored schedules for bills and embedded schedules for display groups', () => {
    const stored = [{ ...entry, buy_rate: 0.4 }];
    expect(buildTariffLookupMaps([tariff], [], stored).scheduleMap.get(7)).toBe(stored[0]);
    expect(buildTariffLookupMaps([tariff], [], stored, 'embedded').scheduleMap.get(7)).toBe(entry);
});

it('preserves net cost when display groups retain separate tariff versions', () => {
    const row = { day: new Date(0), tariff_id: 1, tariff_schedule_id: 7, grid_power: 2000,
        load_power: 0, battery_power: 0, solar_power: 0 };
    const inputs = {
        siteId: 'test', schedule: new Schedule([tariff], 'UTC'), todayRaw: [],
        priorAggregates: [row, { ...row, tariff_id: 2, grid_power: -500 }],
        ...buildTariffLookupMaps([tariff], [{ ...tariff, id: 2 }], []),
    };
    const bill = usageBuckets(inputs, 'name');
    const display = usageBuckets(inputs, 'version');
    expect(bill).toHaveLength(1);
    expect(bill[0].cost).toBeCloseTo(0.3);
    expect(display.map(row => row.gridUsage)).toEqual([2000, -500]);
    expect(display[0].cost + display[1].cost).toBeCloseTo(bill[0].cost);
});
