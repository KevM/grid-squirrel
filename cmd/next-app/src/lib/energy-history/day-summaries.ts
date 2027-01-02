import type { DayRollup } from './compact-energy';

export interface SummaryRecord extends Omit<DayRollup, 'day'> { day_start: Date; revision: string }
function summary(s: SummaryRecord): DayRollup {
    return { site_id:s.site_id, day:new Date(s.day_start), tariff_id:Number(s.tariff_id),
        tariff_schedule_id:s.tariff_schedule_id===null ? null : Number(s.tariff_schedule_id),
        load_power:Number(s.load_power), solar_power:Number(s.solar_power), grid_power:Number(s.grid_power), battery_power:Number(s.battery_power),
        sample_import_wh:Number(s.sample_import_wh), sample_export_wh:Number(s.sample_export_wh),
        sample_charge_wh:Number(s.sample_charge_wh), sample_discharge_wh:Number(s.sample_discharge_wh), sample_count:Number(s.sample_count) };
}

/** Index once per snapshot. Preserve the query's schedule order within each revision. */
export function summariesByRevision(rows: SummaryRecord[]) {
    const index = new Map<string, DayRollup[]>();
    for (const row of rows) {
        let group = index.get(row.revision);
        if (!group) {
            group = [];
            index.set(row.revision, group);
        }
        group.push(summary(row));
    }
    return index;
}
