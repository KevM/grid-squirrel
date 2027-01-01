import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import type { TripForecast } from '../contracts/calendar';
import type { EvCalendarForecastDTO } from '../contracts/forecast';
import type { TransientMapStop, LatLng } from '../contracts/map';

type ForecastResponse = { forecast: EvCalendarForecastDTO };
type TripResponse = ForecastResponse & { trips: TripForecast[] };
type ChargeResponse = ForecastResponse & {
    jobs: SiteLoadProfile[];
    snapshot: { vehicleJobId: string } | null;
};

function endpoint(siteId: string, path: string) {
    return `/api/site/${encodeURIComponent(siteId)}/ev-calendar/${path}`;
}

async function write<T>(siteId: string, path: string, body: object, message: string, method: 'POST' | 'PATCH' = 'POST'): Promise<T> {
    const response = await fetch(endpoint(siteId, path), {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(message);
    return response.json();
}

export function syncCalendar(siteId: string, message: string) {
    return write<ForecastResponse>(siteId, 'sync', { force: true }, message);
}

export function confirmCharge(siteId: string, vehicleJobId: string, socPct: number, chargeEndedAt: string) {
    return write<ChargeResponse>(siteId, 'soc', {
        action: 'confirm_charge', vehicleJobId, socPct, chargeEndedAt,
    }, 'Could not update battery charge.');
}

export function dismissCharge(siteId: string, chargeEndedAt: string) {
    return write<ForecastResponse>(siteId, 'soc', { action: 'dismiss_charge', chargeEndedAt }, 'Could not dismiss charge prompt.');
}

export function toggleExcluded(siteId: string, trip: TripForecast) {
    return write<TripResponse>(siteId, `trips/${trip.id}`, { excluded: !trip.excluded }, 'Could not update trip.', 'PATCH');
}

export function ignorePlace(siteId: string, tripId: number, label: string) {
    return write<TripResponse>(siteId, 'ignored-locations', { tripId, label }, 'Could not ignore location.');
}

export async function loadTrips(siteId: string, signal: AbortSignal): Promise<{ trips: TripForecast[]; home: LatLng | null }> {
    const response = await fetch(endpoint(siteId, 'trips'), { cache: 'no-store', signal });
    if (!response.ok) throw new Error('Could not load upcoming trips.');
    return response.json();
}

export async function loadStops(siteId: string, vehicleId: string, date: string, signal: AbortSignal) {
    const response = await fetch(endpoint(siteId, `map-stops?date=${encodeURIComponent(date)}`), { cache: 'no-store', signal });
    if (!response.ok) return null;
    const data = await response.json() as { home: LatLng | null; stops: TransientMapStop[] };
    return { home: data.home, stops: data.stops.filter(stop => stop.vehicleJobId === vehicleId && stop.date === date) };
}
