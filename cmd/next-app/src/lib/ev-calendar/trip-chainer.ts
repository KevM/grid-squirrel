import { Temporal } from '@js-temporal/polyfill';
import { drivingWallKwh, type ResolvedCarDrivingSettings } from '@/features/smart-shift/domain/jobs';
import type { CalendarTrip } from './calendar-trips';

// Per-car daily trip chaining. Each car starts the day at home, visits its events in order, and
// ends at home. Between two events it drives straight on (A → B) when the gap is short — under 90
// minutes, or too short to make the round trip home — and otherwise goes home in between
// (A → Home → B). Distances come from an injected router so this stays testable offline and
// provider-neutral. Coordinates and legs live only in memory for one sync.

export const CHAIN_GAP_MINUTES = 90;
export const METERS_PER_MILE = 1609.344;

function isSamePlace(a: LatLng, b: LatLng): boolean {
    const dLat = (a.latitude - b.latitude) * 111_320;
    const dLng = (a.longitude - b.longitude) * 111_320 * Math.cos((a.latitude * Math.PI) / 180);
    return Math.hypot(dLat, dLng) <= 100;
}

export interface LatLng {
    latitude: number;
    longitude: number;
}

/** A provider identity is only for the transient map response. */
export interface LocatedPlace extends LatLng {
    applePlaceId?: string;
    applePlaceName?: string;
}

export interface DrivingLeg {
    distanceMeters: number;
    durationSeconds: number;
}

/** Geocoding and driving distance. Implementations must not persist what they return. */
export interface TripRouter {
    locate(location: string): Promise<LocatedPlace | null>;
    leg(from: LatLng, to: LatLng): Promise<DrivingLeg | null>;
    /** Optional batched leg lookup from one origin to many destinations (e.g. Apple Maps /v1/etas). */
    legsFrom?(from: LatLng, destinations: readonly LatLng[]): Promise<(DrivingLeg | null)[]>;
}

export type TripSkipReason = 'over_driving_limit' | 'location_not_found';

export interface PlannedTrip {
    /** The calendar the event came from; a car's day is chained across all of them. */
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    localDate: string;
    start: Temporal.ZonedDateTime;
    end: Temporal.ZonedDateTime;
    /** Travel-adjusted time the car leaves home (inherited from the chain's first stop when chained). */
    departAt: Temporal.ZonedDateTime;
    /** Travel-adjusted time the car returns home (or `end` when chained into the next stop / skipped). */
    returnAt: Temporal.ZonedDateTime;
    displayTitle: string;
    /** Salted location hash, for "ignore this place"; never the address. */
    locationHash: string;
    /** Driving attributed to this event (inbound leg, plus the drive home when it ends a run). */
    distanceMiles: number | null;
    estimatedWallKwh: number | null;
    /** Return-leg wall kWh attributed to this stop (0 for non-final chained stops, null when skipped). */
    returnWallKwh: number | null;
    chainedFromPrevious: boolean;
    /** User override: true = force chain from previous stop, false = force return home, null = automatic. */
    chainOverride?: boolean | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface ChainOptions {
    home: LatLng;
    router: TripRouter;
    /** Home round-trip limit; a function when trips come from calendars with different limits. */
    maxRoundTripMiles: number | ((trip: CalendarTrip) => number);
    drivingByJob: ReadonlyMap<string, ResolvedCarDrivingSettings>;
    /** `${eventUidHash}:${vehicleJobId}` keys the user excluded; they are kept but not driven. */
    excludedKeys?: ReadonlySet<string>;
    /** `${eventUidHash}:${vehicleJobId}` -> true (force chain) or false (force separate). */
    chainOverrides?: ReadonlyMap<string, boolean>;
}

export const tripKey = (trip: { eventUidHash: string; vehicleJobId: string }) => `${trip.eventUidHash}:${trip.vehicleJobId}`;

const sameSpot = (a: LatLng, b: LatLng) => a.latitude === b.latitude && a.longitude === b.longitude;
const ZERO_LEG: DrivingLeg = { distanceMeters: 0, durationSeconds: 0 };
const round = (value: number, places: number) => Math.round(value * 10 ** places) / 10 ** places;

interface Stop {
    trip: CalendarTrip;
    at: LatLng;
    out: DrivingLeg;
    back: DrivingLeg;
    meters: number;
    chained: boolean;
}

function plan(trip: CalendarTrip, fields: Partial<PlannedTrip>): PlannedTrip {
    return {
        subscriptionId: trip.subscriptionId,
        vehicleJobId: trip.vehicleJobId,
        eventUidHash: trip.eventUidHash,
        localDate: trip.localDate,
        start: trip.start,
        end: trip.end,
        departAt: trip.start,
        returnAt: trip.end,
        displayTitle: trip.displayTitle,
        locationHash: trip.locationHash,
        distanceMiles: null,
        estimatedWallKwh: null,
        returnWallKwh: null,
        chainedFromPrevious: false,
        chainOverride: null,
        excluded: false,
        skipReason: null,
        ...fields,
    };
}

const ROUTER_CONCURRENCY = 6;

async function mapWithConcurrency<T, R>(
    items: readonly T[],
    limit: number,
    worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
    if (items.length === 0) return [];
    const results = new Array<R>(items.length);
    let cursor = 0;
    const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (cursor < items.length) {
            const index = cursor;
            cursor += 1;
            results[index] = await worker(items[index], index);
        }
    });
    await Promise.all(workers);
    return results;
}

/** Plans every car's day; returns one PlannedTrip per input trip, sorted by car, then start. */
export async function chainDailyTrips(trips: readonly CalendarTrip[], options: ChainOptions): Promise<PlannedTrip[]> {
    const limitMiles = (trip: CalendarTrip) =>
        (typeof options.maxRoundTripMiles === 'number' ? options.maxRoundTripMiles : options.maxRoundTripMiles(trip));
    const leg = async (from: LatLng, to: LatLng) => (sameSpot(from, to) ? ZERO_LEG : options.router.leg(from, to));
    const groups = new Map<string, CalendarTrip[]>();
    for (const trip of trips) {
        const key = `${trip.vehicleJobId}\0${trip.localDate}`;
        const list = groups.get(key) ?? [];
        list.push(trip);
        groups.set(key, list);
    }

    const sortedGroups: CalendarTrip[][] = [];
    const activeTrips: CalendarTrip[] = [];
    for (const dayTrips of groups.values()) {
        dayTrips.sort((a, b) => Temporal.ZonedDateTime.compare(a.start, b.start));
        sortedGroups.push(dayTrips);
        for (const trip of dayTrips) {
            if (!options.excludedKeys?.has(tripKey(trip))) {
                activeTrips.push(trip);
            }
        }
    }

    // Phase 1: Geocode all non-excluded trips concurrently instead of one-by-one.
    const locatedList = await mapWithConcurrency(
        activeTrips,
        ROUTER_CONCURRENCY,
        trip => options.router.locate(trip.location),
    );
    const locatedByTrip = new Map<CalendarTrip, LatLng | null>();
    for (let i = 0; i < activeTrips.length; i += 1) {
        locatedByTrip.set(activeTrips[i], locatedList[i]);
    }

    // Phase 2: Resolve Home→Stop (batched when the router supports legsFrom) and Stop→Home concurrently.
    const resolvedTrips = activeTrips.filter(trip => locatedByTrip.get(trip) != null);
    if (options.router.legsFrom && resolvedTrips.length > 0) {
        const uniqueDestinations: LatLng[] = [];
        const seenDest = new Set<string>();
        for (const trip of resolvedTrips) {
            const point = locatedByTrip.get(trip)!;
            if (sameSpot(options.home, point)) continue;
            const key = `${point.latitude},${point.longitude}`;
            if (seenDest.has(key)) continue;
            seenDest.add(key);
            uniqueDestinations.push(point);
        }
        if (uniqueDestinations.length > 0) {
            await options.router.legsFrom(options.home, uniqueDestinations);
        }
    }
    const homeLegsList = await mapWithConcurrency(
        resolvedTrips,
        ROUTER_CONCURRENCY,
        async trip => {
            const at = locatedByTrip.get(trip)!;
            const [out, back] = await Promise.all([
                leg(options.home, at),
                leg(at, options.home),
            ]);
            return { out, back };
        },
    );
    const homeLegsByTrip = new Map<CalendarTrip, { out: DrivingLeg | null; back: DrivingLeg | null }>();
    for (let i = 0; i < resolvedTrips.length; i += 1) {
        homeLegsByTrip.set(resolvedTrips[i], homeLegsList[i]);
    }

    const planned: PlannedTrip[] = [];
    interface DayChain {
        stops: Stop[];
        directPairs: Array<{ index: number; from: LatLng; to: LatLng }>;
    }
    const dayChains: DayChain[] = [];
    for (const dayTrips of sortedGroups) {
        const stops: Stop[] = [];
        for (const trip of dayTrips) {
            if (options.excludedKeys?.has(tripKey(trip))) {
                planned.push(plan(trip, { excluded: true }));
                continue;
            }
            const at = locatedByTrip.get(trip) ?? null;
            const homeLegs = homeLegsByTrip.get(trip);
            const out = homeLegs?.out ?? null;
            const back = homeLegs?.back ?? null;
            if (!at || !out || !back) {
                planned.push(plan(trip, { skipReason: 'location_not_found' }));
                continue;
            }
            if ((out.distanceMeters + back.distanceMeters) / METERS_PER_MILE > limitMiles(trip)) {
                planned.push(plan(trip, { skipReason: 'over_driving_limit' }));
                continue;
            }
            stops.push({ trip, at, out, back, meters: 0, chained: false });
        }

        const directPairs: Array<{ index: number; from: LatLng; to: LatLng }> = [];
        for (let index = 1; index < stops.length; index += 1) {
            const stop = stops[index];
            const previous = stops[index - 1];
            const gapSeconds = previous.trip.end.until(stop.trip.start, { largestUnit: 'seconds' }).seconds;
            const homeAndBackSeconds = previous.back.durationSeconds + stop.out.durationSeconds;
            const override = options.chainOverrides?.get(tripKey(stop.trip));
            const shouldChain = override !== undefined
                ? override
                : (gapSeconds < CHAIN_GAP_MINUTES * 60 || gapSeconds < homeAndBackSeconds);
            if (shouldChain && !isSamePlace(previous.at, stop.at)) {
                directPairs.push({ index, from: previous.at, to: stop.at });
            }
        }
        dayChains.push({ stops, directPairs });
    }

    // Phase 3: Resolve all direct stop-to-stop chain legs concurrently across all days.
    const allDirectRequests = dayChains.flatMap((chain, chainIndex) =>
        chain.directPairs.map(pair => ({ chainIndex, ...pair })),
    );
    const directResults = await mapWithConcurrency(
        allDirectRequests,
        ROUTER_CONCURRENCY,
        req => leg(req.from, req.to),
    );
    const directByChainAndIndex = new Map<string, DrivingLeg | null>();
    for (let i = 0; i < allDirectRequests.length; i += 1) {
        const req = allDirectRequests[i];
        directByChainAndIndex.set(`${req.chainIndex}:${req.index}`, directResults[i]);
    }

    for (let chainIndex = 0; chainIndex < dayChains.length; chainIndex += 1) {
        const { stops } = dayChains[chainIndex];
        for (let index = 0; index < stops.length; index += 1) {
            const stop = stops[index];
            const previous = stops[index - 1];
            if (!previous) {
                stop.meters += stop.out.distanceMeters;
                continue;
            }
            const gapSeconds = previous.trip.end.until(stop.trip.start, { largestUnit: 'seconds' }).seconds;
            const homeAndBackSeconds = previous.back.durationSeconds + stop.out.durationSeconds;
            const override = options.chainOverrides?.get(tripKey(stop.trip));
            const shouldChain = override !== undefined
                ? override
                : (gapSeconds < CHAIN_GAP_MINUTES * 60 || gapSeconds < homeAndBackSeconds);
            const direct = shouldChain
                ? (isSamePlace(previous.at, stop.at)
                    ? { distanceMeters: 0, durationSeconds: 0 }
                    : (directByChainAndIndex.get(`${chainIndex}:${index}`) ?? null))
                : null;
            if (direct) {
                stop.meters += direct.distanceMeters;
                stop.chained = true;
            } else {
                previous.meters += previous.back.distanceMeters;
                stop.meters += stop.out.distanceMeters;
            }
        }
        const last = stops[stops.length - 1];
        if (last) last.meters += last.back.distanceMeters;

        let chainDepartAt: Temporal.ZonedDateTime | null = null;
        for (let index = 0; index < stops.length; index += 1) {
            const stop = stops[index];
            const miles = stop.meters / METERS_PER_MILE;
            const driving = options.drivingByJob.get(stop.trip.vehicleJobId);
            const kwh = driving ? drivingWallKwh(miles, driving) : null;
            const outSeconds = Math.max(0, Math.ceil(stop.out.durationSeconds));
            const backSeconds = Math.max(0, Math.ceil(stop.back.durationSeconds));
            const departAt: Temporal.ZonedDateTime = stop.chained && chainDepartAt
                ? chainDepartAt
                : stop.trip.start.subtract({ seconds: outSeconds });
            chainDepartAt = departAt;
            const returnsHome = index === stops.length - 1 || !stops[index + 1].chained;
            const returnMiles = returnsHome ? stop.back.distanceMeters / METERS_PER_MILE : 0;
            const returnKwh = driving ? drivingWallKwh(returnMiles, driving) : null;
            planned.push(plan(stop.trip, {
                departAt,
                returnAt: returnsHome ? stop.trip.end.add({ seconds: backSeconds }) : stop.trip.end,
                distanceMiles: round(miles, 1),
                estimatedWallKwh: kwh === null ? null : round(kwh, 2),
                returnWallKwh: returnKwh === null ? null : round(returnKwh, 2),
                chainedFromPrevious: stop.chained,
                chainOverride: options.chainOverrides?.get(tripKey(stop.trip)) ?? null,
            }));
        }
    }

    return planned.sort((a, b) =>
        a.vehicleJobId.localeCompare(b.vehicleJobId) || Temporal.ZonedDateTime.compare(a.start, b.start));
}
