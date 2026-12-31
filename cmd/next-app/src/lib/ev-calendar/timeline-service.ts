import { createHash } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { loadTimelineInputs, planHousehold, type VehicleInputs } from './timeline-inputs';
import { projectTimeline, type TimelineTrace } from './timeline-projection';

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

export function buildTimeline(household: Household, siteId: string, memberId: string, jobId: string) {
    const { inputs, currencyCode, basis } = household;
    const index = inputs.findIndex(input => input.car.id === jobId);
    if (index < 0) return null;
    const { now, timeZone, timing, trips, visibleSubscriptionIds, intervals, context, billingCycleEndSec } = inputs[index];
    const trace: TimelineTrace = { consumption: [], gains: new Map(), expectedKwh: 0 };
    const plan = planHousehold(inputs.map((input, i) => i === index ? { ...input, trace } : input))[index];
    if (plan.status === 'missing_tariff' || plan.status === 'missing_efficiency') return null;
    const projection = projectTimeline(plan, trace, now, timeZone);
    if (!projection) return null;

    const midnight = Temporal.Instant.fromEpochMilliseconds(+now).toZonedDateTimeISO(timeZone)
        .toPlainDate().add({ days: 1 }).toZonedDateTime({ timeZone }).epochMilliseconds;
    let expiry = Math.min(+now + 300_000, midnight);
    function expireAt(ms: number) {
        if (ms > +now) expiry = Math.min(expiry, ms);
    }
    expireAt(billingCycleEndSec * 1000);
    for (const period of timing?.tariffTimeline ?? []) {
        expireAt(period.start * 1000);
        expireAt(period.end * 1000);
    }
    for (const point of projection.points) {
        expireAt(Date.parse(point.startAt));
        expireAt(Date.parse(point.endAt));
    }
    // Billing clips the outer segments to a moving query window. Retain
    // real rate changes inside the ten local dates, independent of fetch time.
    const tomorrow = Temporal.Instant.fromEpochMilliseconds(midnight).toZonedDateTimeISO(timeZone);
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
        intervals, slots: context?.slots,
    })).digest('hex');
    return {
        version: 1, vehicleJobId: jobId, timeZone, currencyCode, revision,
        asOf: now.toISOString(), validUntil: new Date(expiry).toISOString(),
        status: plan.status, needsChargingStop: Boolean(plan.needsChargingStop || plan.status === 'exceeds_capacity'),
        anchorAt: plan.estimatedSoc.recordedAt,
        reasonTripId: laterTrip(projection.sessions, projection.points, tomorrow.add({ days: 2 }).epochMilliseconds),
        currentPct: plan.estimatedSoc.socPct, floorPct: plan.comfortFloorPct,
        coverageEnd: projection.days.at(-1)!.date,
        ...projection,
    };
}

export async function getTimeline(siteId: string, memberId: string, jobId: string) {
    const household = await loadTimelineInputs(siteId, memberId, jobId, new Date());
    if (typeof household === 'string') return household;
    return buildTimeline(household, siteId, memberId, jobId) ?? 'unavailable';
}
