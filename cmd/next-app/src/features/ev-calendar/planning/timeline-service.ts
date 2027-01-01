import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { loadTimelineInputs, prepareVehicle, type VehicleInputs } from './timeline-inputs';
import { projectTimeline, type TimelineTrace } from './timeline-projection';

import { Conflict, optionsFor, ticket, type Edit, type PreviewRequest, type Scenario } from './timeline-alternatives';

interface Household {
    inputs: VehicleInputs[];
    currencyCode: string;
    basis: string;
}

// A later appointment explains a visible window only when its deadline is
// an unambiguous departure. Do not infer a destination from daily totals.
export function laterTrip(
    sessions: { charge: { startAt: string; deadlineAt: string } }[],
    points: { startAt: string; tripId?: number }[], cutoff: number,
) {
    const deadlines = new Set(sessions.filter(({ charge }) =>
        Date.parse(charge.startAt) < cutoff && Date.parse(charge.deadlineAt) >= cutoff,
    ).map(({ charge }) => charge.deadlineAt));
    const candidates = points.filter(point => deadlines.has(point.startAt));
    return candidates.length === 1 ? candidates[0].tripId : undefined;
}

export function buildTimeline(household: Household, siteId: string, memberId: string, jobId: string,
    scenario?: Scenario, capture?: (trace: TimelineTrace) => void) {
    const request = prepareTimeline(household, siteId, memberId, jobId);
    return request ? renderTimeline(request, scenario, capture) : null;
}

// Only request-invariant inputs belong here. Each option gets a fresh trace
// and can expire earlier than the baseline at its own first event.
function prepareTimeline(household: Household, siteId: string, memberId: string, jobId: string) {
    const index = household.inputs.findIndex(input => input.car.id === jobId);
    if (index < 0) return null;
    const { inputs, currencyCode, basis } = household;
    const { now, timeZone, timing, trips, visibleSubscriptionIds, intervals, context, billingCycleEndSec } = inputs[index];
    const localNow = Temporal.Instant.fromEpochMilliseconds(+now).toZonedDateTimeISO(timeZone);
    const tomorrow = localNow.toPlainDate().add({ days: 1 }).toZonedDateTime({ timeZone });
    const midnight = tomorrow.epochMilliseconds;
    let expiry = Math.min(+now + 300_000, midnight);
    function expireAt(ms: number) {
        if (ms > +now) expiry = Math.min(expiry, ms);
    }
    expireAt(billingCycleEndSec * 1000);
    for (const period of timing?.tariffTimeline ?? []) {
        expireAt(period.start * 1000);
        expireAt(period.end * 1000);
    }
    // Billing clips the outer segments to a moving query window. Retain
    // real rate changes inside the ten local dates, independent of fetch time.
    const horizon = tomorrow.add({ days: 9 }).epochMilliseconds / 1000;
    const tariffs = timing?.tariffTimeline?.filter(t => t.end * 1000 > +now && t.start < horizon)
        .map(t => ({ ...t, start: t.start * 1000 <= +now ? 0 : t.start, end: Math.min(t.end, horizon) }));

    // Fingerprint inputs once per home. Exclude fetch timestamps, derived
    // current levels and presentation labels that change between requests.
    const revision = createHash('sha256').update(JSON.stringify({
        basis, siteId, memberId, jobId, currencyCode, timeZone, billingCycleEndSec,
        cars: inputs.map(({ car, confirmedAnchor, unavailableUntil }) =>
            [car.id, car.carSettings, confirmedAnchor, unavailableUntil]),
        visible: [...visibleSubscriptionIds ?? []].sort(),
        trips: trips.map(t => [t.id, t.subscriptionId, t.vehicleJobId, t.startAt, t.endAt,
            t.departAt, t.returnAt, t.chainedFromPrevious, t.excluded, t.skipReason,
            t.distanceMiles, t.estimatedWallKwh, t.returnWallKwh]).sort(([a], [b]) => Number(a) - Number(b)),
        periods: timing?.periods, pricingPeriods: timing?.pricingPeriods, tariffs,
        intervals, adjustments: inputs[index].adjustments, slots: context?.slots,
    })).digest('hex');
    const cutoff = localNow.startOfDay().add({ days: 3 }).epochMilliseconds / 1000;
    return {
        planVehicle: prepareVehicle(inputs, index), now, timeZone, jobId, currencyCode, revision, expiry, cutoff,
        reasonCutoff: tomorrow.add({ days: 2 }).epochMilliseconds,
    };
}

function renderTimeline(request: NonNullable<ReturnType<typeof prepareTimeline>>,
    scenario?: Scenario, capture?: (trace: TimelineTrace) => void) {
    const { planVehicle, now, timeZone, jobId, currencyCode, revision, reasonCutoff } = request;
    const trace: TimelineTrace = { consumption: [], gains: new Map(), expectedKwh: 0 };
    const plan = planVehicle({ trace, scenario });
    if (plan.status === 'missing_tariff' || plan.status === 'missing_efficiency') return null;
    const projection = projectTimeline(plan, trace, now, timeZone);
    if (!projection) {
        if (scenario) throw new Conflict(scenario.edits[0]?.sessionKey ?? '');
        throw new Error('Invalid timeline projection');
    }
    capture?.(trace);

    let expiry = request.expiry;
    for (const point of projection.points) {
        const start = Date.parse(point.startAt);
        const end = Date.parse(point.endAt);
        if (start > +now) expiry = Math.min(expiry, start);
        if (end > +now) expiry = Math.min(expiry, end);
    }
    return {
        version: 1, vehicleJobId: jobId, timeZone, currencyCode, revision,
        asOf: now.toISOString(), validUntil: new Date(expiry).toISOString(),
        status: plan.status, needsChargingStop: Boolean(plan.needsChargingStop || plan.status === 'exceeds_capacity'),
        anchorAt: plan.estimatedSoc.recordedAt,
        reasonTripId: laterTrip(projection.sessions, projection.points, reasonCutoff),
        currentPct: plan.estimatedSoc.socPct, floorPct: plan.comfortFloorPct,
        coverageEnd: projection.days.at(-1)!.date,
        ...projection,
    };
}

export function preview(household: Household, site: string, member: string, request: PreviewRequest, actual: number) {
    const { vehicleJobId: job, revision, sessionKey, edits } = request;
    const prepared = prepareTimeline(household, site, member, job);
    if (!prepared) throw new Conflict(sessionKey);
    let trace: TimelineTrace | undefined;
    const original = renderTimeline(prepared, undefined, (t) => {
        trace = t;
    });
    if (!original || original.revision !== revision || Date.parse(original.validUntil) <= actual || !trace) {
        throw new Conflict(sessionKey);
    }
    const now = +prepared.now;
    const { cutoff } = prepared;
    const baseline = original;
    const sessions = original.sessions.map((s) => ({ ...s, gain: trace?.gains.get(s.charge) ?? 0 }));
    const available = sessions
        .filter(({ charge }) => {
            const start = Date.parse(charge.startAt);
            // A recommendation starting now is not evidence that the car is plugged in.
            return start < cutoff * 1000 && Date.parse(charge.endAt) > actual &&
                (start > actual || start === Math.floor(now / 1000) * 1000);
        })
        .slice(0, 12);
    for (const key of [sessionKey, ...edits.map((e) => e.sessionKey)]) {
        if (!available.some((s) => s.key === key)) throw new Conflict(key);
    }
    const scenario = { sessions, revision, cutoff, edits, rateChanges: trace.rateChanges ?? [] };
    const calculate = (changes: Edit[]) => {
        if (!changes.length) return baseline;
        const value = renderTimeline(prepared, { ...scenario, edits: changes });
        if (
            !value ||
            value.sessions.some((s) => Date.parse(s.charge.startAt) < actual &&
                !sessions.some(original => s.key === original.key && s.charge.startAt === original.charge.startAt))
        )
            throw new Conflict(sessionKey);
        if (value.points.some((point) => point.afterPct === null && point.kind !== 'charge')) {
            value.needsChargingStop = true;
        }
        return value;
    };
    const timeline = calculate(edits);
    const index = sessions.findIndex((s) => s.key === sessionKey);
    const candidates: Edit[] = [
        { kind: 'skip', sessionKey },
        ...optionsFor(scenario, index, Math.floor(now / 1000), trace.blocked ?? []).map((g) => ({
            kind: 'move' as const,
            sessionKey,
            gapKey: g.gapKey,
        })),
    ];
    const selected = edits.find(edit => edit.sessionKey === sessionKey);
    const otherEdits = edits.filter(edit => edit.sessionKey !== sessionKey);
    const options = candidates.map((edit) => {
        try {
            const same = selected?.kind === edit.kind &&
                (edit.kind === 'skip' || (selected.kind === 'move' && selected.gapKey === edit.gapKey));
            const result = same ? timeline : calculate([...otherEdits, edit]);
            const charge = result.sessions.find((s) => s.key === sessionKey)?.charge;
            return {
                edit,
                timeline: result,
                partial: charge ? charge.wallKwh < sessions[index].charge.wallKwh : false,
            };
        } catch (error) {
            if (!(error instanceof Conflict)) throw error;
            return { edit, reason: 'unavailable' };
        }
    });
    const deadline = Math.min(cutoff, Date.parse(sessions[index].charge.deadlineAt) / 1000);
    const blocked = trace.blocked?.some(gap => gap.endSec > now / 1000 && gap.startSec < deadline);
    return { timeline, options, blockedReason: blocked ? 'home_window_required' : undefined };
}

export async function getTimeline(siteId: string, memberId: string, jobId: string, request?: PreviewRequest) {
    const actual = Date.now();
    const ms = request ? Number(request.token.split('.')[0]) : actual;
    if (request && (ms > actual || ms + 300000 <= actual || ticket(request.revision, ms) !== request.token)) {
        throw new Conflict(request.sessionKey);
    }
    const household = await loadTimelineInputs(siteId, memberId, jobId, new Date(ms));
    if (typeof household === 'string') return household;
    if (request) return preview(household, siteId, memberId, request, Date.now());
    const value = buildTimeline(household, siteId, memberId, jobId);
    return value ? { ...value, previewToken: ticket(value.revision, ms) } : 'unavailable';
}
