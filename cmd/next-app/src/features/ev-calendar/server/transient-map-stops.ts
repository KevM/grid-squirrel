import { tripKey } from '../domain/trip-key';
import type { TransientMapStop, LatLng } from '../contracts/map';
import { locatePlaces } from './route-lookups';
import { weatherArea } from './weather-area';
import { isPaused } from '@/lib/emergency-controls';
import type { CalendarSyncDeps } from './calendar-sync-service';
import { calendarCars } from '../domain/calendar-cars';
import type { CalendarTrip } from './calendar-trips';
import type { CalendarSubscriptionForSync } from './ev-calendar-repo';
import type { TripForecast } from '../contracts/calendar';
import { attributeFeed, expandFeed, fetchCalendar } from './calendar-feed';
import { forecastWindow } from './calendar-window';

function haversineMiles(a: LatLng, b: LatLng): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const dLat = toRad(b.latitude - a.latitude);
    const dLon = toRad(b.longitude - a.longitude);
    const lat1 = toRad(a.latitude);
    const lat2 = toRad(b.latitude);
    const sinLat = Math.sin(dLat / 2);
    const sinLon = Math.sin(dLon / 2);
    const h = sinLat * sinLat + Math.cos(lat1) * Math.cos(lat2) * sinLon * sinLon;
    return 2 * 3958.7613 * Math.asin(Math.min(1, Math.sqrt(h)));
}

function activeMapKeys(trips: readonly TripForecast[], nowMs: number): Set<string> {
    return new Set(trips.filter(t =>
        !t.excluded && t.skipReason === null && Date.parse(t.endAt) > nowMs,
    ).map(tripKey));
}

// The caller supplies the viewer's repository. Coordinates and lookups belong
// to this request only, even for simultaneous requests on the same site.
export async function getTransientMapStops(
    siteId: string,
    date: string | null,
    deps: CalendarSyncDeps,
): Promise<{ home: LatLng | null; stops: TransientMapStop[] }> {
    if (await isPaused('calendars_paused')) return { home: null, stops: [] };
    const result = await loadTransientMapStops(siteId, deps, deps.now().epochMilliseconds, date);
    if (!result.stops.length) return result;

    // A trip may have ended or been removed on another instance during geocoding.
    const current = await deps.repo.listTripForecasts?.(siteId) ?? [];
    const active = activeMapKeys(current, deps.now().epochMilliseconds);
    return { home: result.home, stops: result.stops.filter(stop => active.has(tripKey(stop))) };
}

async function loadTransientMapStops(
    siteId: string,
    deps: CalendarSyncDeps,
    nowMs: number,
    date: string | null,
): Promise<{ home: LatLng | null; stops: TransientMapStop[] }> {
    const [context, subscriptions, jobs, basis, persisted] = await Promise.all([
        deps.repo.getSiteContext(siteId),
        deps.repo.listSubscriptionsForSync(siteId),
        deps.listJobs(siteId),
        deps.repo.forecastBasis(siteId),
        deps.repo.listTripForecasts ? deps.repo.listTripForecasts(siteId) : Promise.resolve([]),
    ]);
    if (!context?.home) return { home: null, stops: [] };
    if (subscriptions.length === 0) return { home: context.home, stops: [] };
    const cars = calendarCars(jobs, 'updatedAt');
    if (cars.length === 0) return { home: context.home, stops: [] };
    const router = deps.createRouter(context.home);
    if (!router) return { home: context.home, stops: [] };

    const active = activeMapKeys(persisted, nowMs);
    if (active.size === 0) return { home: context.home, stops: [] };
    const window = forecastWindow(deps.now(), context.timeZone);
    const fetchedCalendars = await Promise.all(
        subscriptions.map(async subscription => ({
            subscription,
            fetched: await fetchCalendar(deps, subscription, false),
        })),
    );
    const candidateTrips: Array<{
        subscription: CalendarSubscriptionForSync;
        trip: CalendarTrip;
    }> = [];
    for (const { subscription, fetched } of fetchedCalendars) {
        if (fetched.kind !== 'body') continue;
        const expansion = expandFeed(fetched.body, window);
        const attribution = attributeFeed(siteId, subscription, expansion, cars, basis, context.memberEmails);
        for (const trip of attribution.trips) {
            if (date && trip.localDate !== date) continue;
            const key = tripKey(trip);
            if (basis.excludedKeys.has(key) || !active.has(key)) continue;
            if (trip.end.epochMilliseconds <= nowMs) continue;
            candidateTrips.push({ subscription, trip });
        }
    }

    const coordsByLocation = await locatePlaces(
        candidateTrips.map(item => item.trip.location),
        location => router.locate(location).catch(() => null),
    );

    const stops: TransientMapStop[] = [];
    for (const { subscription, trip } of candidateTrips) {
        const coords = coordsByLocation.get(trip.location);
        if (!coords) continue;
        if (2 * haversineMiles(context.home, coords) > subscription.maxRoundTripMiles) continue;
        const weatherLocation = trip.weatherLocation ?? weatherArea(trip.location);
        stops.push({
            eventUidHash: trip.eventUidHash,
            vehicleJobId: trip.vehicleJobId,
            date: trip.localDate,
            title: trip.displayTitle,
            ...(weatherLocation ? { weatherLocation } : {}),
            latitude: coords.latitude,
            longitude: coords.longitude,
            ...(coords.applePlaceId ? { applePlaceId: coords.applePlaceId } : {}),
            ...(coords.applePlaceName ? { applePlaceName: coords.applePlaceName } : {}),
        });
    }
    return { home: context.home, stops };
}
