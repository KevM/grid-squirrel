import { periodIndex, summarizeDraws } from './period-usage';
import { describe, expect, it } from 'vitest';
import { buildSmartShiftPresentation } from './build-presentation';
import { computeSmartShiftBarGeometry } from './bar-geometry';
import { SMART_SHIFT_COPY } from './presentation-model';
import type { SmartShiftViewModel } from '../view-model';
import type { SmartShiftSafetyDTO } from '@/features/load-planning/contracts';

function makeViewModel(safety: SmartShiftSafetyDTO = { kind: 'nowSafe' }): SmartShiftViewModel {
    const nowSec = Math.floor(Date.parse('2026-11-28T16:00:00Z') / 1000);
    const recStart = nowSec + 2 * 3600;
    const recEnd = recStart + 2 * 3600;
    return {
        state: 'ready',
        site: { id: 's1', name: 'Home', timezone: 'America/Chicago' },
        currencyCode: 'USD',
        nowSec,
        billingCycleEndSec: nowSec + 5 * 86400,
        balanceSourceTimeSec: nowSec,
        minorUnit: 0.01,
        jobs: [
            {
                id: 'car',
                name: 'Charge the car',
                kind: 'car',
                energyKwh: 20,
                durationHours: 2,
                carSettings: {
                    capacityKwh: 60,
                    initialStateOfCharge: 40,
                    targetStateOfCharge: 70,
                    chargingLevel: 'level2',
                },
                size: null,
                actionVerb: null,
                symbol: null,
                sortOrder: 0,
                isSelected: true,
                isLastEv: true,
            },
        ],
        selectedJobId: 'car',
        timing: {
            hasTariff: true,
            hasCycleData: true,
            activeIsCheapest: false,
            periods: [],
            pricingPeriods: [
                { name: 'PEAK', marginalCost: 0.4, basis: 'buyRate', cycleNetExportKwh: -40, isActive: true, nextStartPhrase: null, buyRate: 0.4, sellRate: 0.04 },
                { name: 'OFF_PEAK', marginalCost: 0.04, basis: 'sellRate', cycleNetExportKwh: 25, isActive: false, nextStartPhrase: 'at 12:00 PM', buyRate: 0.12, sellRate: 0.04 },
            ],
            tariffTimeline: [
                { start: nowSec - 3600, end: recStart, periodKey: 'PEAK', name: 'PEAK', buyRate: 0.4, sellRate: 0.04 },
                { start: recStart, end: recEnd + 3600, periodKey: 'OFF_PEAK', name: 'OFF_PEAK', buyRate: 0.12, sellRate: 0.04 },
            ],
            nextStartPhraseByKey: {},
        },
        evaluations: [
            {
                profileId: 'car',
                projection: 'history',
                comparison: {
                    costNow: 8,
                    recommendedStart: recStart,
                    recommendedEnd: recEnd,
                    recommendedCost: 0.8,
                    savings: 7.2,
                    bestAlternativeSavings: 7.2,
                    estimatedSolarContribution: 0,
                    horizonStart: nowSec,
                    horizonEnd: nowSec + 86400,
                    evaluatedStarts: [nowSec, recStart],
                    assumptions: ['Uses recent grid history.'],
                    hasUnobservedBalance: false,
                    lanes: [
                        {
                            periodKey: 'PEAK',
                            startKwh: -40,
                            recommended: [],
                            startNow: [],
                            projectedKwh: -40,
                            projectedAfterRecommendedKwh: -40,
                            projectedAfterStartNowKwh: -60,
                        },
                        {
                            periodKey: 'OFF_PEAK',
                            startKwh: 25,
                            recommended: [],
                            startNow: [],
                            projectedKwh: 25,
                            projectedAfterRecommendedKwh: 5,
                            projectedAfterStartNowKwh: 25,
                        },
                    ],
                    periodSwitches: [recStart],
                    projectionEnd: nowSec + 5 * 86400,
                    projectionEndsAtRateChange: false,
                    safetyEnd: nowSec + 5 * 86400,
                    safety,
                    ruledOut:
                        safety.kind === 'nowUnsafe'
                            ? { start: nowSec, cost: 0.5, periodKey: 'PEAK' }
                            : null,
                    usesHistory: true,
                },
            },
        ],
        unavailableReason: null,
        usesSolar: false,
        solarAttribution: null,
        forecastStatus: 'none',
        forecastFetchedAtSec: null,
        energyDataThrough: '2026-11-28T16:00:00Z',
        calculatedAt: '2026-11-28T16:00:00Z',
    };
}

describe('smart-shift-presentation & voice-and-terms lint', () => {
    it('uses chronological draws and period rows without reordering the source timeline', () => {
        const model = makeViewModel();
        const expected = buildSmartShiftPresentation(model);
        const timeline = model.timing!.tariffTimeline;
        const [peak, offPeak] = timeline;
        const split = model.nowSec + 3600;
        timeline.splice(0, 2, offPeak, { ...peak, start: split }, { ...peak, end: split });
        expect(buildSmartShiftPresentation(model)).toEqual(expected);
        expect(timeline[0]).toBe(offPeak);
    });

    it('builds verdict, choices, slot, ruledOutNote, and torn bar geometry', () => {
        const res = buildSmartShiftPresentation(makeViewModel({ kind: 'nowSafe' }));
        expect(res.kind).toBe('verdict');
        if (res.kind !== 'verdict') return;

        expect(res.verdict.claimsSaving).toBe(true);
        expect(res.verdict.subtitle).toBe('About $7.20 cheaper than now');
        expect(res.verdict.choices).toHaveLength(2);
        expect(res.verdict.slot?.label).toBe('Save $7.20');
        expect(res.verdict.rateBars[0].periodKey).toBe('PEAK');

        const geom = computeSmartShiftBarGeometry(res.verdict.rateBars, res.verdict.slot, 220, 'recommended');
        // PEAK has baselinePosition = +40, maxSpan = 20 -> 40 > 20 * 1.5 -> torn!
        expect(geom.tornKeys.has('PEAK')).toBe(true);
        expect(geom.tornKeys.has('OFF_PEAK')).toBe(false);

        const unsafeRes = buildSmartShiftPresentation(makeViewModel({ kind: 'nowUnsafe', periodKey: 'PEAK' }));
        expect(unsafeRes.kind).toBe('verdict');
        if (unsafeRes.kind === 'verdict') {
            expect(unsafeRes.verdict.why).toContain('Starting now would draw on your');
            expect(unsafeRes.verdict.ruledOutNote).toContain('Charging now would be cheaper if the sun holds');
        }

        const noSafeRes = buildSmartShiftPresentation(makeViewModel({ kind: 'noSafeStart', periodKey: 'PEAK' }));
        expect(noSafeRes.kind).toBe('verdict');
        if (noSafeRes.kind === 'verdict') {
            expect(noSafeRes.verdict.claimsSaving).toBe(false);
            expect(noSafeRes.verdict.subtitle).toContain('The least risky time');
        }
    });

    it('contains zero forbidden terms from docs/voice-and-terms.md', () => {
        const verdictRes = buildSmartShiftPresentation(makeViewModel({ kind: 'nowUnsafe', periodKey: 'PEAK' }));
        const parts: string[] = [...Object.values(SMART_SHIFT_COPY)];
        if (verdictRes.kind === 'verdict') {
            parts.push(
                verdictRes.verdict.title,
                verdictRes.verdict.subtitle,
                verdictRes.verdict.chartTitle,
                verdictRes.verdict.chartSubtitle,
                verdictRes.verdict.why,
                verdictRes.verdict.ruledOutNote ?? '',
                ...verdictRes.verdict.notes,
                ...verdictRes.verdict.choices.flatMap(c => [c.label, c.price, c.caption]),
                ...verdictRes.verdict.rateBars.flatMap(b => [
                    b.name,
                    b.rate,
                    b.recommended.total,
                    b.recommended.explanation,
                    b.now.total,
                    b.now.explanation,
                ]),
            );
        }
        const corpus = parts.join(' ');
        expect(corpus).not.toMatch(/!|\bLoad Timing\b|\bTOU\b|\btariff\b|\bexport cushion\b|\bimport gap\b/i);
    });
});

it('keeps source rates and chronological labels distinct without changing the source', () => {
    const timing = makeViewModel().timing!;
    const [segment] = timing.tariffTimeline;
    const late = { ...segment, name: 'Later', buyRate: 0.33, start: segment.start + 60 };
    timing.tariffTimeline = [late, { ...segment, name: 'Earlier' }];
    const index = periodIndex(timing, [], 'USD');
    expect(index.nameOf(segment.periodKey)).toBe('Earlier');
    expect(index.rateText(segment.periodKey, false)).toBe('$0.33/kWh');
    expect(index.rows[0].buy).toBe('$0.40/kWh');
    expect(index.rateValue('OFF_PEAK', false)).toBe(0.12);
    expect(index.rateText('absent', true)).toBe('—');
    expect(timing.tariffTimeline[0]).toBe(late);
});

it('shares usage totals and picks the first largest draw without changing the cost order', () => {
    const draws = [
        { key: 'a', kwh: 1, fromBank: 0, bankWithoutRun: null },
        { key: 'b', kwh: 5, fromBank: 2, bankWithoutRun: 2 },
        { key: 'c', kwh: 5, fromBank: 3, bankWithoutRun: 3 },
    ];
    const usage = summarizeDraws(draws);
    expect(usage.total).toBe(11);
    expect(usage.covered).toBe(5);
    expect(usage.largest?.key).toBe('b');
    expect(usage.byPeriod.get('c')).toBe(draws[2]);
    expect(usage.draws.map(d => d.key)).toEqual(['a', 'b', 'c']);
    expect(summarizeDraws([])).toMatchObject({ total: 0, covered: 0, largest: undefined });
});
