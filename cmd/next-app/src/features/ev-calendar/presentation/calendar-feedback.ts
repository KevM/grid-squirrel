import type { TripForecast } from '../contracts/calendar';

/** One line about the calendars, and the part of it that asks the owner to do something. */
interface CalendarFeedback {
    summary: string;
    advice?: string;
}

export function calendarFeedback({
    status, needsDefault, taggedOnly, multipleCars, upcoming, stats,
}: {
    status: string | null;
    needsDefault: boolean;
    taggedOnly: boolean;
    multipleCars: boolean;
    upcoming: TripForecast[];
    stats?: readonly ({ instances: number; excluded: { no_vehicle: number; no_location: number } } | undefined)[];
}): CalendarFeedback {
    if (status === 'paused') return { summary: 'Calendar sync is paused.', advice: 'Calendar sync is paused.' };
    if (status === 'no_cars') return { summary: 'Add a car in Smart Shift to plan trips.' };
    if (status === 'no_home_location') return { summary: 'Add your home address to calculate driving distances.' };
    if (status?.startsWith('maps_')) return { summary: 'Apple Maps could not calculate routes. Try syncing again later.' };
    if (status === 'pending' || !status) return { summary: 'Waiting for calendar sync.' };
    if (status !== 'ok' && status !== 'not_modified') return { summary: 'Could not sync all calendars. Try again later.' };

    const count = upcoming.filter(trip => !trip.excluded && !trip.skipReason).length;
    const scope = multipleCars ? ' across all cars' : '';
    const summary = count
        ? `Calendar synced. ${count} upcoming ${count === 1 ? 'trip' : 'trips'}${scope}.`
        : 'Calendar synced. No upcoming drives in the next 10 days.';
    const withAdvice = (advice: string): CalendarFeedback => ({ summary: `${summary} ${advice}`, advice });
    if (needsDefault) {
        return withAdvice('Choose a default car in Smart Shift → Manage Jobs to include untagged events.');
    }
    if (count) return { summary };
    if (upcoming.length) {
        if (upcoming.every(trip => trip.excluded)) return withAdvice('All trips were excluded.');
        if (upcoming.every(trip => trip.skipReason === 'over_driving_limit')) {
            return withAdvice('All trips exceed the calendar’s driving limit.');
        }
        if (upcoming.every(trip => trip.skipReason === 'location_not_found')) {
            return withAdvice('Apple Maps could not find a route. Check the event addresses.');
        }
        return withAdvice('Check skipped and excluded trips.');
    }
    if (taggedOnly) return withAdvice('Add a matching car tag to events with a driving address.');
    if (stats?.length && stats.every(entry => entry?.instances === 0)) {
        return { summary: 'Calendar synced. No events found in the next 10 days.' };
    }
    if (stats?.some(entry => entry?.excluded.no_vehicle)) {
        return withAdvice('Add a matching car tag to events with a driving address.');
    }
    if (stats?.some(entry => entry?.excluded.no_location)) {
        return withAdvice('Add a driving address to events with no location.');
    }
    return withAdvice('Check event locations and ignored places.');
}
