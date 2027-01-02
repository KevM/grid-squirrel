import type { TripForecast } from '../contracts/calendar';

/** Travel-adjusted departure time (seconds); falls back to event start when `departAt` is absent. */
export function tripAwayStartSec(trip: TripForecast): number {
    const startSec = Math.floor(Date.parse(trip.startAt) / 1000);
    if (!trip.departAt) return startSec;
    const departSec = Math.floor(Date.parse(trip.departAt) / 1000);
    return Number.isFinite(departSec) ? Math.min(departSec, startSec) : startSec;
}

/** Travel-adjusted home return time (seconds); falls back to event end when `returnAt` is absent. */
export function tripAwayEndSec(trip: TripForecast): number {
    const endSec = Math.floor(Date.parse(trip.endAt) / 1000);
    if (!trip.returnAt) return endSec;
    const returnSec = Math.floor(Date.parse(trip.returnAt) / 1000);
    return Number.isFinite(returnSec) ? Math.max(returnSec, endSec) : endSec;
}

/** Shared calendars expose a future departure only, never an appointment or return time. */
export function sharedDepartureMs(trip: TripForecast, nowMs: number): number | null {
    const departure = Date.parse(trip.departAt ?? '');
    return departure > nowMs && Date.parse(trip.endAt) > nowMs && trip.distanceMiles !== null ? departure : null;
}

/** Trips arrive in departure order. A gap of five minutes or less cannot support a home charge. */
export function groupDrivingBlocks(trips: readonly TripForecast[]): TripForecast[][] {
    const blocks: TripForecast[][] = [];
    for (const trip of trips) {
        const block = blocks.at(-1);
        const previous = block?.at(-1);
        if (block && previous && (trip.chainedFromPrevious || tripAwayStartSec(trip) <= tripAwayEndSec(previous) + 300)) {
            block.push(trip);
        } else {
            blocks.push([trip]);
        }
    }
    return blocks;
}
