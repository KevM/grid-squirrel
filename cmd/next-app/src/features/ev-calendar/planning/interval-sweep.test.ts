import { expect, it, vi } from 'vitest';
import { intervalSweep } from './interval-sweep';
import { bankKey, projectPeriodBanks } from './export-banks';

it('matches an exhaustive scan for gaps, overlaps, unordered rows and a rewind', () => {
    const rows = [[0, 8], [1, 3], [4, 5], [10, 12]];
    for (const input of [rows, [...rows].reverse()]) {
        const overlap = intervalSweep(input, row => row[0], row => row[1]);
        for (const start of [0, 1, 3, 5, 8, 9, 10, 12, 2]) {
            expect([...overlap(start, start + 2)]).toEqual(input.filter(([a, b]) => a < start + 2 && b > start));
        }
    }
});

it('visits a linear number of rows across adjacent half-hour queries', () => {
    const rows = Array.from({ length: 480 }, (_, i) => i * 1800);
    const end = vi.fn((start: number) => start + 1800);
    const overlap = intervalSweep(rows, start => start, end);
    for (const start of rows) expect([...overlap(start, start + 1800)]).toEqual([start]);
    expect(end.mock.calls.length).toBeLessThanOrEqual(rows.length * 3);
});

it('integrates a partial final slot, preserves first-match solar and falls back to grid history', () => {
    const rate = { tariffName: 'Plan', buyRate: 0.4, sellRate: 0.1, name: 'Day', periodKey: 'day' };
    const banks = projectPeriodBanks({
        timing: { hasTariff: true, hasCycleData: true, activeIsCheapest: false, periods: [],
            pricingPeriods: [], tariffTimeline: [], nextStartPhraseByKey: {} },
        timeline: [{ ...rate, start: 0, end: 900 }, { ...rate, periodKey: 'night', start: 900, end: 3600 }],
        intervals: [{ periodStart: 900, periodEnd: 1800, powerKw: 5 }, { periodStart: 0, periodEnd: 1800, powerKw: 3 }],
        context: { timeZone: 'UTC', asOf: 0, slots: [{ localMinute: 0, homeKw: 1 }, { localMinute: 30, gridNetExportKw: -2 }] },
        nowSec: 0, billingCycleEndSec: 2700, timeZone: 'UTC',
    });
    expect(banks.get(bankKey('Plan', 'day'))).toBe(0.5);
    expect(banks.get(bankKey('Plan', 'night'))).toBe(0.5);
});
