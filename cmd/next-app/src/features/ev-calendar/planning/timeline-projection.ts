import { Temporal } from '@js-temporal/polyfill';
import type { PlannedChargeSessionDTO, VehicleChargePlanDTO } from '../contracts/forecast';

interface Consumption {
    tripId?: number;
    temperatureAdjusted?: boolean;
    start: number;
    end: number;
    endpoint: 'home' | 'stop' | 'unknown';
    batteryKwh: number;
}

/** Request-local only. Never attach the trace to the headless plan. */
export interface TimelineTrace {
    consumption: Consumption[];
    expectedKwh: number;
    rateChanges?: number[];
    blocked?: { startSec: number; endSec: number }[];
    keys?: Map<PlannedChargeSessionDTO, string>;
    gains: Map<PlannedChargeSessionDTO, number>;
}

interface Change extends Consumption {
    sessionKey?: string;
    needsStop?: boolean;
}

const iso = (ms: number) => new Date(ms).toISOString();

export function projectTimeline(plan: VehicleChargePlanDTO, trace: TimelineTrace, now: Date, timeZone: string) {
    const sessions = [plan.charge1, plan.charge2, ...plan.additionalCharges ?? []]
        .filter((charge): charge is PlannedChargeSessionDTO => charge !== null)
        .map((charge, i) => ({ key: trace.keys?.get(charge) ?? 'charge-' + i, charge }));
    const consumed = trace.consumption.reduce((sum, event) => sum + event.batteryKwh, 0);
    if (Math.abs(consumed - trace.expectedKwh) > 1e-6) return null;
    // Combine unassigned consumption at the same instant, especially private
    // trips already in progress. Their number and identities stay private.
    const other = new Map<number, Change>();
    const changes: Change[] = [];
    for (const c of trace.consumption) {
        if (c.tripId !== undefined) changes.push(c);
        else {
            const previous = other.get(c.end);
            other.set(c.end, { ...c, batteryKwh: (previous?.batteryKwh ?? 0) + c.batteryKwh });
        }
    }
    changes.push(...other.values());
    for (const { key, charge } of sessions) {
        const gain = trace.gains.get(charge);
        if (gain === undefined) return null;
        changes.push({
            sessionKey: key, start: Date.parse(charge.startAt), end: Date.parse(charge.endAt),
            endpoint: 'home', batteryKwh: -gain, needsStop: charge.needsChargingStop,
        });
    }
    changes.sort((a, b) => a.end - b.end || a.start - b.start);
    const capacity = plan.capacityKwh;
    const initial = plan.estimatedSoc.socPct * capacity / 100;
    if (!(capacity > 0) || !Number.isFinite(initial)) return null;
    const pct = (kwh: number) => Math.round(Math.min(100, Math.max(0, kwh * 100 / capacity)) * 100) / 100;
    const floor = plan.comfortFloorPct * capacity / 100;

    // Preserve the planner's order of operations and full precision. Entry i
    // is the settled balance before change i, without any in-flight charge.
    const settled = [initial];
    const charges: Change[] = [];
    for (const c of changes) {
        if (![c.start, c.end, c.batteryKwh].every(Number.isFinite) || c.end < c.start) return null;
        settled.push(settled[settled.length - 1] - c.batteryKwh);
        if (c.sessionKey) charges.push(c);
    }

    function batteryAt(ms: number, before?: Change) {
        // Start immediately before all events ending at this instant. A trip
        // ending as a charge begins counts, even when the charge itself does not.
        let lo = 0;
        let hi = changes.length;
        while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            if (changes[mid].end < ms) lo = mid + 1;
            else hi = mid;
        }
        let level = settled[lo];
        for (let i = lo; i < changes.length && changes[i].end === ms; i++) {
            if (changes[i] !== before) level -= changes[i].batteryKwh;
        }
        for (const c of charges) {
            if (c.start < ms && ms < c.end) level -= c.batteryKwh * (ms - c.start) / (c.end - c.start);
        }
        return level;
    }

    let firstShortfallAt: string | null = initial < floor ? now.toISOString() : null;
    let unknownFrom = Infinity;
    let awaitingStop = plan.status === 'exceeds_capacity' ||
        Boolean(plan.needsChargingStop && !sessions.some(s => s.charge.needsChargingStop));
    const points = [];
    for (const [index, c] of changes.entries()) {
        const level = settled[index];
        // A daily allowance can settle during an overnight session. Count
        // elapsed energy for that checkpoint without adding it twice.
        const overlapping = !c.sessionKey && charges.some(charge => charge.start < c.end && c.end < charge.end);
        const partial = overlapping
            ? batteryAt(c.end, c) - level : 0;
        const before = c.sessionKey ? batteryAt(c.start, c) : level + partial;
        const after = settled[index + 1] + partial;
        if (after > capacity + 1e-6) return null;
        const low = after < floor - 1e-6;
        if (low && !firstShortfallAt) firstShortfallAt = iso(Math.max(+now, c.start));
        if (after < -1e-6 || (awaitingStop && low && !c.sessionKey)) {
            unknownFrom = Math.min(unknownFrom, c.end);
        }
        if (c.needsStop) awaitingStop = true;
        const kind = c.sessionKey ? 'charge' : c.tripId !== undefined ? 'trip' : 'other';
        points.push({
            key: c.sessionKey ?? (kind === 'trip' ? 'trip-' + c.tripId : 'other-' + index),
            temperatureAdjusted: c.temperatureAdjusted,
            kind, tripId: c.tripId, sessionKey: c.sessionKey, endpoint: c.endpoint,
            startAt: iso(c.start), endAt: iso(c.end),
            beforePct: c.start >= unknownFrom ? null : pct(before),
            afterPct: c.end >= unknownFrom ? null : pct(after),
            quality: c.end >= unknownFrom ? 'unknown' : kind === 'other' ? 'partial' : 'estimated',
        });
        // Preserve the last known zero, including when a charge starts at that instant.
        if (after <= 1e-6 && !c.sessionKey) unknownFrom = Math.min(unknownFrom, c.end);
    }
    const today = Temporal.Instant.fromEpochMilliseconds(+now).toZonedDateTimeISO(timeZone).toPlainDate();
    const days = [];
    const last = changes.at(-1)?.end ?? +now;
    for (let d = 0; d < 10; d++) {
        const date = today.add({ days: d });
        const end = date.add({ days: 1 }).toZonedDateTime({ timeZone }).epochMilliseconds;
        days.push({ date: date.toString(), endPct: end >= unknownFrom ? null : pct(batteryAt(end)) });
        if (end >= last && d + 1 >= plan.dailyTotals.length) break;
    }
    points.sort((a, b) => a.startAt.localeCompare(b.startAt));
    return { points, days, sessions, firstShortfallAt };
}
