import { drivingAdjustments } from './driving-temperature';
import { describe, expect, it, vi } from 'vitest';
import type { VehicleInputs } from './timeline-inputs';
import { buildTimeline } from './timeline-service';

vi.mock('@/lib/db', () => ({ pool: {} }));

function inputs(): VehicleInputs {
    return {
        car: {
            id: 'car', name: 'EV', kind: 'car', energyKwh: 30, durationHours: 4, sortOrder: 0,
            isSelected: true, isLastEv: true,
            carSettings: {
                capacityKwh: 80, initialStateOfCharge: 68, targetStateOfCharge: 80,
                chargingLevel: 'level2', efficiencyMiPerKwh: 3, chargingEfficiency: .8,
                comfortFloorPct: 20, dailyBaselineMiles: 0,
            },
        },
        now: new Date('2026-12-08T10:00:00Z'), timeZone: 'UTC', billingCycleEndSec: 1800000000,
        estimatedSoc: { socPct: 68, source: 'manual', confidence: 'anchored', recordedAt: '2026-12-08T09:00:00Z' },
        timing: null, intervals: null, context: null, visibleSubscriptionIds: new Set(['mine']),
        trips: [{
            id: 12, subscriptionId: 'mine', vehicleJobId: 'car', eventUidHash: 'secret-hash',
            date: '2026-12-08', startAt: '2026-12-08T11:00:00Z', endAt: '2026-12-08T12:00:00Z',
            departAt: '2026-12-08T10:30:00Z', returnAt: '2026-12-08T12:30:00Z',
            displayTitle: 'Secret appointment', distanceMiles: 60, estimatedWallKwh: 20,
            excluded: false, skipReason: null, chainedFromPrevious: false,
        }],
    };
}

function project(input: VehicleInputs, viewer = 'me') {
    return buildTimeline({ inputs: [input], currencyCode: 'USD', basis: 'v1' }, 'home', viewer, 'car');
}

describe('timeline baseline', () => {
    it('uses battery rather than wall energy, and changes revision only when the inputs change', () => {
        const input = inputs();
        const result = project(input);
        expect(result?.points[0]).toMatchObject({ tripId: 12, beforePct: 68, afterPct: 48 });
        expect(result?.points[0].startAt).toBe('2026-12-08T10:30:00.000Z');
        expect(result?.revision).toBeTruthy();
        expect(project(input)).toEqual(result);
        expect(project(input, 'other')?.revision).not.toBe(result?.revision);
        expect(project({ ...input, now: new Date(+input.now + 300) })?.revision).toBe(result?.revision);
        expect(project({ ...input, trips: [] })?.revision).not.toBe(result?.revision);
        expect(result?.validUntil).toBe('2026-12-08T10:05:00.000Z');
    });

    it('reserves shared demand at departure without disclosing appointment metadata', () => {
        const result = project({ ...inputs(), visibleSubscriptionIds: new Set() });
        expect(result?.points[0]).toMatchObject({ kind: 'other', startAt: '2026-12-08T10:30:00.000Z', afterPct: 48 });
        expect(JSON.stringify(result)).not.toMatch(/Secret|secret-hash|tripId|subscriptionId|distance|11:00:00|12:30:00/);
    });

    it('charges only the remaining return leg after a manual correction and hides shared ongoing times', () => {
        const input = inputs();
        input.now = new Date('2026-12-08T11:15:00Z');
        input.estimatedSoc.recordedAt = input.now.toISOString();
        input.trips = [{ ...input.trips[0], returnWallKwh: 6 }];
        expect(project(input)?.points[0].afterPct).toBe(62);
        const shared = project({ ...input, visibleSubscriptionIds: new Set() });
        expect(shared?.points[0]).toMatchObject({ startAt: input.now.toISOString(), afterPct: 62 });
    });

    it('reports a projection invariant failure separately from missing inputs', async () => {
        const projection = await import('./timeline-projection');
        const stub = vi.spyOn(projection, 'projectTimeline').mockReturnValueOnce(null);
        try {
            expect(() => project(inputs())).toThrow('Invalid timeline projection');
        } finally {
            stub.mockRestore();
        }
    });

    it('keeps other members out of the viewer’s chain', () => {
        const input = inputs();
        const first = input.trips[0];
        const hidden = { ...first, id: 13, distanceMiles: 3, estimatedWallKwh: 1, subscriptionId: 'private', chainedFromPrevious: true,
            departAt: '2026-12-08T12:30Z', startAt: '2026-12-08T13:00Z',
            endAt: '2026-12-08T13:30Z', returnAt: '2026-12-08T14:00Z' };
        input.trips = [first, hidden];
        expect(project(input)?.points[0].endpoint).toBe('home');
        input.trips = [first, { ...hidden, chainedFromPrevious: false },
            { ...hidden, id: 14, subscriptionId: 'mine', departAt: '2026-12-08T12:45Z' }];
        expect(project(input)?.points[0].endpoint).toBe('stop');
    });

    it('places the daily allowance on its local day', () => {
        const input = inputs();
        input.car.carSettings!.dailyBaselineMiles = 1;
        const other = project(input)?.points.find(p => p.kind === 'other');
        expect(other?.startAt).toMatch(/^2026-12-08T23:59:59/);
    });

    it('distinguishes intermediate stops from the home return and ignores excluded trips', () => {
        const input = inputs();
        const trip = input.trips[0];
        input.trips = [{ ...trip, returnAt: trip.endAt, returnWallKwh: 0 }, {
            ...trip, id: 13, chainedFromPrevious: true, startAt: '2026-12-08T12:15:00Z',
            endAt: '2026-12-08T14:00:00Z', returnAt: '2026-12-08T15:00:00Z',
        }, { ...trip, id: 14, excluded: true }];
        expect(project(input)?.points.map(p => [p.endpoint, p.afterPct])).toEqual([['stop', 48], ['home', 28]]);
    });
});

it('ignores moving query edges but invalidates a change to rates or export credits', () => {
    const input = inputs();
    const start = +input.now / 1000;
    input.timing = {
        hasTariff: true, hasCycleData: true, activeIsCheapest: true,
        periods: [{ name: 'Night', basis: 'buy', cycleNetExportKwh: 0, isActive: true, buyRate: .12, sellRate: .05 }],
        pricingPeriods: [], nextCheaper: null, nextCheaperPhrase: null, nextStartPhraseByKey: {},
        tariffTimeline: [{ start, end: start + 11 * 86400, name: 'Night', tariffName: 'Home',
            periodKey: 'Night', buyRate: .12, sellRate: .05 }],
    };
    const revision = project(input)?.revision;
    expect(revision).toBeTruthy();
    input.now = new Date(+input.now + 1000);
    const segment = input.timing.tariffTimeline[0];
    segment.start++;
    segment.end++;
    expect(project(input)?.revision).toBe(revision);
    input.timing.periods[0].cycleNetExportKwh++;
    expect(project(input)?.revision).not.toBe(revision);
    input.timing.periods[0].cycleNetExportKwh--;
    segment.buyRate = .14;
    expect(project(input)?.revision).not.toBe(revision);
});

it('does not label an unknown return as home or invent prices when charging is required', () => {
    const input = inputs();
    input.trips[0].returnAt = null;
    expect(project(input)?.points[0].endpoint).toBe('unknown');
    input.trips[0].estimatedWallKwh = 60;
    expect(project(input)).toBeNull();
});

it('attributes a later deadline only to a single visible departure', async () => {
    const { laterTrip } = await import('./timeline-service');
    const cutoff = Date.parse('2026-12-11T00:00Z');
    const later = '2026-12-11T08:15:00.000Z';
    const session = { charge: { startAt: '2026-12-10T20:00:00Z', deadlineAt: later } };
    const trip = { startAt: later, tripId: 7 };
    expect(laterTrip([session], [trip], cutoff)).toBe(7);
    expect(laterTrip([session], [trip, { ...trip, tripId: 8 }], cutoff)).toBeUndefined();
    expect(laterTrip([session], [{ startAt: later }], cutoff)).toBeUndefined();
    expect(laterTrip([session], [trip], cutoff + 86400000)).toBeUndefined();
});

it('replays a constrained household without mutating the recommendation', async () => {
    const { preview } = await import('./timeline-service');
    const input = inputs();
    const start = +input.now / 1000;
    input.timing = {
        hasTariff: true,
        hasCycleData: true,
        activeIsCheapest: true,
        periods: [],
        pricingPeriods: [],
        nextCheaper: null,
        nextCheaperPhrase: null,
        nextStartPhraseByKey: {},
        tariffTimeline: [
            {
                start,
                end: start + 11 * 86400,
                name: 'Cheap',
                periodKey: 'low',
                tariffName: 'T',
                buyRate: 0.1,
                sellRate: 0.02,
            },
        ],
    };
    input.trips = [
        ...input.trips,
        {
            ...input.trips[0],
            id: 13,
            date: '2026-12-09',
            estimatedWallKwh: 45,
            startAt: '2026-12-09T11:00Z',
            endAt: '2026-12-09T14:00Z',
            departAt: '2026-12-09T10:00Z',
            returnAt: '2026-12-09T15:00Z',
        },
    ];
    const baseline = project(input)!;
    expect(baseline.sessions.length).toBeGreaterThan(0);
    const request = { vehicleJobId: 'car', revision: baseline.revision, sessionKey: 'charge-0', token: '', edits: [] };
    const household = { inputs: [input], basis: 'v1', currencyCode: 'USD' };
    const result = preview(household, 'home', 'me', request, +input.now);
    expect(result.timeline).toEqual(baseline);
    expect(result.options[0].timeline?.sessions).toHaveLength(0);
    expect(result.options[0].timeline?.firstShortfallAt).toBeTruthy();
    expect(result.options.some((o) => o.partial)).toBe(true);
    const move = result.options.find((o) => o.partial)!;
    const immediate = { ...input, trips: input.trips.slice(1), estimatedSoc: { ...input.estimatedSoc, socPct: 35 } };
    const cheap = input.timing.tariffTimeline![0];
    immediate.timing = { ...input.timing, tariffTimeline: [
        { ...cheap, end: start + 6 * 3600 },
        { ...cheap, start: start + 6 * 3600, buyRate: 0.55, periodKey: 'high', name: 'Peak' },
    ] };
    const current = project(immediate)!;
    expect(current.sessions[0].charge.startAt).toBe(immediate.now.toISOString());
    const active = preview({ ...household, inputs: [immediate] }, 'home', 'me',
        { ...request, revision: current.revision }, +immediate.now + 500);
    expect(active.options[0].timeline?.sessions).toHaveLength(0);
    const planner = await import('./charge-planner');
    const plans = vi.spyOn(planner, 'planVehicleCharges');
    const replay = preview(household, 'home', 'me', { ...request, edits: [move.edit] }, +input.now);
    const passes = plans.mock.calls.length;
    plans.mockRestore();
    expect(replay.timeline).toEqual(move.timeline);
    expect(passes).toBe(1 + replay.options.length); // baseline plus each distinct option
    expect(replay.options.find(option => option.edit.kind === 'move' && move.edit.kind === 'move'
        && option.edit.gapKey === move.edit.gapKey)?.timeline).toBe(replay.timeline);
    expect(replay.options.every(option => !option.timeline || option.timeline.revision === baseline.revision)).toBe(true);
    expect(project(input)).toEqual(baseline);
    expect(() => preview(household, 'home', 'me', { ...request, revision: 'wrong' }, +input.now)).toThrow();
    input.adjustments = drivingAdjustments(input.trips, { [start]: 5 });
    expect(() => preview(household, 'home', 'me', request, +input.now)).toThrow();
    const cold = project(input)!;
    const updated = { ...request, revision: cold.revision };
    const options = preview(household, 'home', 'me', updated, +input.now);
    expect(options.timeline).toEqual(cold);
    const option = options.options.find(o => o.timeline)!;
    expect(preview(household, 'home', 'me', { ...updated, edits: [option.edit] }, +input.now).timeline)
        .toEqual(option.timeline);
});

it('offers priced windows across rates without treating chained stops as home', async () => {
    const { preview } = await import('./timeline-service');
    const input = inputs();
    const start = +input.now / 1000;
    const segment = { name: 'Peak', periodKey: 'peak', tariffName: 'T', buyRate: 0.4, sellRate: 0.02 };
    input.timing = {
        hasTariff: true,
        hasCycleData: true,
        activeIsCheapest: false,
        periods: [],
        pricingPeriods: [],
        nextCheaper: null,
        nextCheaperPhrase: null,
        nextStartPhraseByKey: {},
        tariffTimeline: [
            { ...segment, start, end: start + 36000 },
            {
                ...segment,
                start: start + 36000,
                end: start + 11 * 86400,
                name: 'Night',
                periodKey: 'night',
                buyRate: 0.1,
            },
        ],
    };
    input.billingCycleEndSec = start + 36000;
    const first = input.trips[0];
    input.trips = [
        first,
        {
            ...first,
            id: 13,
            chainedFromPrevious: true,
            estimatedWallKwh: 1,
            startAt: '2026-12-08T14:00Z',
            endAt: '2026-12-08T14:30Z',
            departAt: '2026-12-08T13:45Z',
            returnAt: '2026-12-08T15:00Z',
        },
        {
            ...first,
            id: 14,
            date: '2026-12-09',
            estimatedWallKwh: 45,
            startAt: '2026-12-09T11:00Z',
            endAt: '2026-12-09T14:00Z',
            departAt: '2026-12-09T10:00Z',
            returnAt: '2026-12-09T15:00Z',
        },
    ];
    const second = {
        ...input,
        car: { ...input.car, id: 'second' },
        trips: input.trips.map((t) => ({ ...t, vehicleJobId: 'second' })),
    };
    const later = { ...input, car: { ...input.car, id: 'later' } };
    const household = { inputs: [second, input, later], basis: 'v1', currencyCode: 'USD' };
    const baseline = buildTimeline(household, 'home', 'me', 'car')!;
    const request = { vehicleJobId: 'car', revision: baseline.revision, sessionKey: 'charge-0', token: '', edits: [] };
    const planner = await import('./charge-planner');
    const calls = vi.spyOn(planner, 'planVehicleCharges');
    const result = preview(household, 'home', 'me', request, +input.now);
    const ids = calls.mock.calls.map(([params]) => params.car.id);
    calls.mockRestore();
    expect(ids.filter(id => id === 'second')).toHaveLength(1);
    expect(ids).not.toContain('later');
    expect(ids.filter(id => id === 'car').length).toBeGreaterThan(1);
    expect(result.timeline).toEqual(baseline);
    expect(result.blockedReason).toBe('home_window_required');
    const windows = result.options.flatMap((o) => o.timeline?.sessions.map((s) => s.charge) ?? []);
    expect(windows.some((c) => c.periodName === 'Peak')).toBe(true);
    expect(windows.some((c) => c.periodName === 'Night')).toBe(true);
    expect(windows.every((c) => c.endAt <= '2026-12-08T10:30:00.000Z' || c.startAt >= '2026-12-08T15:00:00.000Z')).toBe(
        true,
    );
    expect(buildTimeline(household, 'home', 'me', 'car')).toEqual(baseline);
});

describe('home temperature in trip projections', () => {
    it('reprices only the cold outbound leg of a cached trip and hides the explanation for shared trips', () => {
        const input = inputs();
        input.trips = [{ ...input.trips[0], returnWallKwh: 10 }];
        const original = project(input);
        const hour = Date.parse('2026-12-08T10:00Z') / 1000;
        input.adjustments = drivingAdjustments(input.trips, { [hour]: -10, [hour + 7200]: 20 });
        const cold = project(input);
        expect(cold?.points[0].afterPct).toBeCloseTo(68 - 10 / .61 - 10, 0);
        expect(cold?.points[0].temperatureAdjusted).toBe(true);
        expect(cold?.revision).not.toBe(original?.revision);
        expect(project(input)).toEqual(cold);
        expect(input.trips[0].estimatedWallKwh).toBe(20);
        expect(JSON.stringify(project({ ...input, visibleSubscriptionIds: new Set() }))).not.toContain('temperatureAdjusted');
        input.now = new Date('2026-12-08T11:15Z');
        input.estimatedSoc.recordedAt = input.now.toISOString();
        expect(project(input)?.points[0].afterPct).toBe(58);
        input.adjustments = drivingAdjustments(input.trips, { [hour + 7200]: -10 });
        expect(project(input)?.points[0].afterPct).toBeCloseTo(68 - 10 / .61, 0);
    });
});
