import { forecastCharges } from '../domain/forecast-charges';
import { describe, expect, it } from 'vitest';
import { projectTimeline, type TimelineTrace } from './timeline-projection';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';

const now = new Date('2026-12-08T10:00:00Z');
const at = (hours: number) => now.getTime() + hours * 3600000;
const iso = (hours: number) => new Date(at(hours)).toISOString();
const session = (hour: number, gain: number): PlannedChargeSessionDTO => ({
    startAt: iso(hour), endAt: iso(hour + 4), deadlineAt: iso(hour + 10),
    fromSocPct: 0, toSocPct: 80, wallKwh: gain, periodName: 'Night',
    estimatedCost: 4, baselineCost: 6, estimatedSavings: 2, usesExportCushion: false,
    exportCushionKwh: 0, gridKwh: gain, coveredThroughDate: '2026-12-11',
});

function fixture() {
    const charge1 = session(12, 32);
    const charge2 = session(36, 38);
    const plan: VehicleChargePlanDTO = {
        vehicleJobId: 'car', vehicleName: 'EV', capacityKwh: 80, targetStateOfCharge: 80,
        comfortFloorPct: 20, estimatedSoc: { socPct: 68, source: 'manual', confidence: 'anchored', recordedAt: iso(0) },
        status: 'planned', mode: 'two_charges', charge1, charge2,
        total10DayWallKwh: 116, coveredDays: 1, dailyTotals: [], avoidedChargeNote: null,
    };
    const trace: TimelineTrace = { consumption: [], expectedKwh: 116 * .8, gains: new Map([[charge1, 25.6], [charge2, 30.4]]) };
    const days = [[4, 6, 5, 5], [18, 6, 3, 6, 5], [7, 7, 3, 6], [35]];
    days.forEach((uses, day) => uses.forEach((pct, index) => {
        const hour = day * 24 + index * 2;
        trace.consumption.push({
            tripId: trace.consumption.length + 1, start: at(hour), end: at(hour + 1),
            endpoint: 'home', batteryKwh: pct * .8,
        });
    }));
    return { plan, trace };
}

describe('event battery projection', () => {
    it('carries unrounded energy through midnight and both charges', () => {
        const { plan, trace } = fixture();
        const result = projectTimeline(plan, trace, now, 'UTC');
        expect(result?.points.map(p => p.afterPct)).toEqual([64, 58, 53, 48, 80, 62, 56, 53, 47, 42, 80, 73, 66, 63, 57, 22]);
        expect(result?.points.filter(p => p.kind === 'charge')).toHaveLength(2);
        expect(result?.days.map(day => day.endPct)).toEqual([64, 61, 57, 22]);
        expect(result?.firstShortfallAt).toBeNull();
    });
    it('orders a return before a charge at the same instant and stops after depletion', () => {
        const { plan, trace } = fixture();
        trace.consumption[3].end = at(12);
        plan.charge2 = null;
        const result = projectTimeline(plan, trace, now, 'UTC');
        expect(result?.points[4].beforePct).toBe(48);
        expect(result?.points.at(-1)?.afterPct).toBeNull();
        expect(result?.firstShortfallAt).toBe(iso(54));
    });
});

it('shows the last zero and leaves later levels unknown even after a charge', () => {
    const { plan, trace } = fixture();
    plan.estimatedSoc.socPct = 20;
    const result = projectTimeline(plan, trace, now, 'UTC');
    expect(result?.points[3].afterPct).toBe(0);
    expect(result?.points[4].beforePct).toBeNull();
    expect(result?.points[4].afterPct).toBeNull();
});

it('settles usual driving once during a charge and rejects inconsistent demand', () => {
    const { plan, trace } = fixture();
    trace.consumption.push({ start: at(14), end: at(14), batteryKwh: .8, endpoint: 'unknown' });
    expect(projectTimeline(plan, trace, now, 'UTC')).toBeNull();
    trace.expectedKwh += .8;
    const result = projectTimeline(plan, trace, now, 'UTC');
    expect(result?.days[0].endPct).toBe(63);
    expect(result?.points.find(p => p.kind === 'other')).toMatchObject({ beforePct: 64, afterPct: 63 });
    expect(result?.points[4].afterPct).toBe(79);
});

it('uses local midnight across the spring DST change', () => {
    const { plan, trace } = fixture();
    const spring = new Date('2026-03-08T06:00:00Z');
    trace.consumption = [{ start: +spring + 23 * 3600000, end: +spring + 23.5 * 3600000,
        tripId: 1, endpoint: 'home', batteryKwh: 8 }];
    trace.expectedKwh = 8;
    plan.charge1 = plan.charge2 = null;
    expect(projectTimeline(plan, trace, spring, 'America/Chicago')?.days).toEqual([
        { date: '2026-03-08', endPct: 68 }, { date: '2026-03-09', endPct: 58 },
    ]);
});

it('matches the overnight projection decoded by PWUsageCore', async () => {
    const { readFile } = await import('node:fs/promises');
    const fixturePath = '../ios-app/Packages/PWUsageCore/Tests/PWUsageCoreTests/Fixtures/ev-timeline.json';
    const wire = JSON.parse(await readFile(fixturePath, 'utf8'));
    const { plan, trace } = fixture();
    plan.charge2 = null;
    Object.assign(plan.charge1!, { fromSocPct: 48, coveredThroughDate: '2026-12-09' });
    trace.consumption = [{ start: at(1), end: at(2), batteryKwh: 16, tripId: 1, endpoint: 'home' }];
    trace.expectedKwh = 16;
    expect(JSON.parse(JSON.stringify(projectTimeline(plan, trace, now, 'UTC')))).toEqual({
        points: wire.points, days: wire.days, sessions: wire.sessions, firstShortfallAt: wire.firstShortfallAt,
    });
});

it('reads each charge timestamp once even with many intervening trips', () => {
    const { plan, trace } = fixture();
    const charge = plan.charge1!;
    const { startAt, endAt } = charge;
    let reads = 0;
    Object.defineProperties(charge, {
        startAt: { get() { reads++; return startAt; } },
        endAt: { get() { reads++; return endAt; } },
    });
    expect(projectTimeline(plan, trace, now, 'UTC')?.points).toHaveLength(16);
    expect(reads).toBe(2);
});

it('settles simultaneous trips before a charge and credits only elapsed energy at midnight', () => {
    const { plan, trace } = fixture();
    plan.charge2 = null;
    trace.consumption = [1, 2].map(tripId => ({
        tripId, start: at(11), end: at(12), endpoint: 'home', batteryKwh: 8,
    }));
    trace.expectedKwh = 16;
    const result = projectTimeline(plan, trace, now, 'UTC');
    expect(result?.points.at(-1)).toMatchObject({ kind: 'charge', beforePct: 48, afterPct: 80 });
    expect(result?.days.map(day => day.endPct)).toEqual([64, 80]);
});

it('bills the same sessions the timeline projects before adapting a second stop for legacy clients', () => {
    const { plan, trace } = fixture();
    plan.charge2!.needsChargingStop = true;
    const extra = session(60, 5);
    plan.additionalCharges = [extra];
    trace.gains.set(extra, 4);
    const projected = projectTimeline(plan, trace, now, 'UTC');
    const { vehicles: [wire], billSummary } = forecastCharges([plan], 'USD');
    expect(wire.charge2).toBeNull();
    expect([wire.charge1, ...wire.additionalCharges ?? []]).toEqual(projected?.sessions.map(s => s.charge));
    expect(billSummary).toMatchObject({ totalPlannedWallKwh: 75, totalEstimatedCost: 12 });
    expect(plan.charge2?.needsChargingStop).toBe(true);
});
