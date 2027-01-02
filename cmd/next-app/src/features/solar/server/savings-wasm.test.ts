import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { evaluateSavingsWasm, savingsCyclesWasm } from './savings-wasm';

const fixtureUrl = new URL(
    '../../../../../ios-app/Packages/PWUsageCore/Tests/PWUsageSavingsTests/Fixtures/savings-wasm.json',
    import.meta.url,
);
const shouldTestWasm = Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm');

type Fixture = Parameters<typeof evaluateSavingsWasm>[0] & { expected: Record<string, number> };

describe('Savings Wasm', () => {
    it.runIf(shouldTestWasm)('matches native costs, history coverage and Payback', async () => {
        const { expected, ...input } = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as Fixture;
        const result = await evaluateSavingsWasm(input);

        expect(result.cycleStart).toBe(Date.parse('2026-06-01T06:00:00Z') / 1000);
        expect(result.cycleEnd).toBe(Date.parse('2026-07-01T06:00:00Z') / 1000);
        for (const [scenario, cost] of Object.entries(expected)) {
            expect(result.lifetime.costs[scenario as keyof typeof result.lifetime.costs]).toBeCloseTo(cost, 9);
        }
        expect(result.lifetime.daysWithData).toBe(1);
        expect(result.lifetime.coverageGaps).toEqual([
            { cause: 'noData', days: 2, ranges: [{ first: '2026-06-11', last: '2026-06-12' }] },
        ]);
        expect(result.payback).toMatchObject({
            components: [{
                component: 'solar',
                netCost: 72,
                paidToDate: expect.closeTo(0.15, 9),
                breakEven: { needsFullYear: { countedDays: 1 } },
            }],
            assumptions: { solarDeclineMeasured: true, solarDecline: 0.008 },
        });
    });
});

describe.runIf(shouldTestWasm)('Savings local cycle anchors', () => {
    it.each([
        ['America/Denver', 8, '2026-03-08T07:00:00Z', '2026-04-08T06:00:00Z'],
        ['America/Denver', 1, '2026-11-01T06:00:00Z', '2026-12-01T07:00:00Z'],
        ['Australia/Lord_Howe', 1, '2026-09-30T13:30:00Z', '2026-10-31T13:00:00Z'],
        ['America/Sao_Paulo', 4, '2018-11-04T03:00:00Z', '2018-12-04T02:00:00Z'],
        ['America/Havana', 1, '2020-11-01T04:00:00Z', '2020-12-01T05:00:00Z'],
        ['Asia/Kathmandu', 31, '2024-02-28T18:15:00Z', '2024-03-30T18:15:00Z'],
    ] as const)('resolves %s day %i from %s', async (timezone, billingDay, startISO, endISO) => {
        const { timeline } = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as Fixture;
        const start = Date.parse(startISO) / 1000;
        const end = Date.parse(endISO) / 1000;
        const { cycles } = await savingsCyclesWasm({
            timeline: { ...timeline, timezone }, billingDay, firstDayStart: start, now: end - 1,
        });
        expect(cycles).toEqual([{ start, end }]);
    });
});

it.runIf(shouldTestWasm)('prices both occurrences of the Denver fall-back hour at the same local rate', async () => {
    const { timeline, days } = JSON.parse(readFileSync(fixtureUrl, 'utf8')) as Fixture;
    const season = timeline.periods[0].seasons[0];
    const flat = season.weekendPeriods[0];
    season.weekendPeriods = [
        { ...flat, toHour: 1 },
        { ...flat, fromHour: 1, toHour: 2, touName: 'ON_PEAK', buyRate: 1 },
        { ...flat, fromHour: 2 },
    ];
    const dayStart = Date.parse('2026-11-01T06:00:00Z') / 1000;
    // 01:00 MDT, 01:00 MST and 02:00 MST, each importing one kWh.
    const gridWh = Array.from({ length: 37 }, (_, i) => [12, 24, 36].includes(i) ? 1000 : 0);
    const day = {
        ...days[0], day: '2026-11-01', dayStart, gridWh, loadWh: gridWh,
        solarWh: gridWh.map(() => 0), batteryWh: gridWh.map(() => null), batterySoc: gridWh.map(() => null),
    };
    const result = await evaluateSavingsWasm({
        timeline, days: [day], billingDay: 1, now: dayStart + 86400, measuredAgingPercentPerYear: undefined,
    });
    expect(result.lifetime.costs.recorded).toBeCloseTo(2.3, 9);
});
