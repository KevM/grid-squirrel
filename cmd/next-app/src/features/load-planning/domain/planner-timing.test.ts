import { expect, it } from 'vitest';
import { plannerTiming } from './planner-timing';

const timing = {
    hasTariff: true, hasCycleData: true, activeIsCheapest: false, periods: [], pricingPeriods: [],
    nextCheaper: null, nextCheaperPhrase: null, nextStartPhraseByKey: {},
};

it('keeps both occurrences of a repeated local hour distinct and preserves rate identity', () => {
    const segment = {
        start: '2026-11-01T01:00:00.900-05:00', end: '2026-11-01T01:00:00-06:00',
        periodKey: 'overnight', name: 'Night', tariffName: 'Winter', buyRate: 0.16, sellRate: 0.04,
    };
    const start = Date.parse('2026-11-01T06:00:00Z') / 1000;
    expect(plannerTiming({ ...timing, tariffTimeline: [segment] }).tariffTimeline)
        .toEqual([{ ...segment, start, end: start + 3600 }]);
    expect(plannerTiming(timing).tariffTimeline).toEqual([]);
});
