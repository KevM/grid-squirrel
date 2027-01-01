import { expect, it } from 'vitest';
import type { DayRecordJson } from '@/lib/day-records';
import { mapDaysToHistoryView } from './history-chart';

const date = '2026-11-19';
const midnight = new Date(2026, 10, 19).getTime();
const record: DayRecordJson = {
    day: date, dayStart: new Date(midnight - 300_000).toISOString(),
    status: 'complete', final: true, fetchedAt: null,
    loadWh: [10, 2, null, null], solarWh: [0, 5, null, null],
    gridWh: [10, -3, 2, null], batteryWh: [0, 1, -2, null], batterySoc: [40, 0, 30, null],
    totals: { solarWh: 5, loadWh: 12, importWh: 12, exportWh: 3, chargeWh: 1, dischargeWh: 2 },
};

it('shares slot conversion while preserving site totals and clipping browser totals at midnight', () => {
    const site = mapDaysToHistoryView([record], date, 'SITE');
    const browser = mapDaysToHistoryView([record], date, 'BROWSER');
    expect(site.totals).toEqual(record.totals);
    expect(site.points).toHaveLength(3);
    expect(browser.points).toEqual(site.points.slice(1));
    expect(browser.points[0]).toMatchObject({ powerWatts: 24, gridWatts: -36, batterySoc: 0 });
    expect(browser.totals).toEqual({ solarWh: 5, loadWh: 2, importWh: 2, exportWh: 3, chargeWh: 1, dischargeWh: 2 });
});

it('only propagates a neighbouring gap in browser mode', () => {
    const days: DayRecordJson[] = [record, { ...record, day: '2026-11-18', status: 'gapped', dayStart: 'invalid' }];
    expect(mapDaysToHistoryView(days, date, 'SITE').status).toBe('complete');
    expect(mapDaysToHistoryView(days, date, 'BROWSER').status).toBe('gapped');
});
