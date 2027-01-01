import { describe, expect, it, vi } from 'vitest';
import { Schedule } from '@/lib/schedule';
import { buildBillLoadTiming, buildMobileBillOutlook } from './mobile-bill-summary';

function scheduleFor(name: string | null) {
    return new Schedule([{
        id: 1, site_id: 'test', name: 'Plan', updated: new Date(0),
        seasons: [{
            id: 1, tariff_id: 1, name: 'Year', from_month: 1, from_day: 1, to_month: 12, to_day: 31,
            buy_rate: 0.3, sell_rate: 0.05,
            schedules: [
                { id: 1, season_id: 1, name, from_hour: 0, from_minute: 0, to_hour: 12, to_minute: 30,
                    from_day_of_week: 0, to_day_of_week: 6, buy_rate: null, sell_rate: null },
                { id: 2, season_id: 1, name: 'Peak', from_hour: 12, from_minute: 30, to_hour: 24, to_minute: 0,
                    from_day_of_week: 0, to_day_of_week: 6, buy_rate: 0.45, sell_rate: null },
            ],
        }],
    }], 'UTC');
}

describe('mobile bill timing', () => {
    const now = new Date('2026-07-08T12:29:00Z');

    it.each([null, '', 'Standard'])('preserves billing identity for %j without resolving a segment twice', name => {
        const schedule = scheduleFor(name);
        const resolve = vi.spyOn(schedule, 'getTariffPeriod');
        const outlook = buildMobileBillOutlook(
            { observedThrough: now.toISOString(), points: [], complete: true },
            schedule, new Date('2026-07-08T12:31:00Z'), now,
        );
        expect(outlook.tariffTimeline.map(segment => [segment.name, segment.periodName])).toEqual([
            ['Standard', name || 'Unknown'], ['Peak', 'Peak'],
        ]);
        expect(resolve).toHaveBeenCalledTimes(2);
    });

    it('reuses the active match when projecting cycle balances', () => {
        const schedule = scheduleFor('Day');
        const resolve = vi.spyOn(schedule, 'getTariffPeriod');
        const view = buildBillLoadTiming({ schedule, now, usage: [], timezone: 'UTC' });
        expect(view?.hasTariff).toBe(true);
        expect(resolve).toHaveBeenCalledTimes(1);
    });
});
