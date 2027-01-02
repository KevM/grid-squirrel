import { expect, it } from 'vitest';
import { summariesByRevision, type SummaryRecord } from './day-summaries';

it('keeps schedule order and separates revisions even for the same site and day', () => {
    const row: SummaryRecord = {
        site_id: 's', revision: 'a', day_start: new Date('2026-01-01'), tariff_id: 1, tariff_schedule_id: null,
        load_power: 5, solar_power: 1, grid_power: 4, battery_power: 0, sample_count: 1,
        sample_import_wh: 4, sample_export_wh: 0, sample_charge_wh: 0, sample_discharge_wh: 0,
    };
    const index = summariesByRevision([row, { ...row, revision: 'b', tariff_id: 2 }, { ...row, tariff_schedule_id: 3 }]);
    expect(index.get('a')?.map(r => r.tariff_schedule_id)).toEqual([null, 3]);
    expect(index.get('b')?.map(r => r.tariff_id)).toEqual([2]);
    expect(index.has('missing')).toBe(false);
});
