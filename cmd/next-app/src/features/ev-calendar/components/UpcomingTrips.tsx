import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import { Button } from '@/components/ui/Button';
import type { TransientMapStop, LatLng } from '../contracts/map';
import type { EvCalendarForecastDTO } from '../contracts/forecast';
import type { TripForecast } from '../contracts/calendar';
import { EvTripsMapKitView } from './EvTripsMapKitView';
import { ignorePlace, loadStops, loadTrips, toggleExcluded } from './forecast-client';

type Props = {
    siteId: string;
    selectedJobId: string;
    forecast: Pick<EvCalendarForecastDTO, 'timeZone' | 'generatedAt' | 'hasCalendars'>;
    busy: boolean;
    error: string | null;
    setError: Dispatch<SetStateAction<string | null>>;
    runAction: (message: string, action: () => Promise<void>) => Promise<void>;
    onForecastUpdated: (next: EvCalendarForecastDTO) => void;
};

const tripLoadError = 'Could not load upcoming trips.';

function tripDays(trips: TripForecast[]) {
    return Array.from(new Set(trips.map(t => t.date))).sort();
}

export function UpcomingTrips({
    siteId, selectedJobId, forecast, busy, error, setError, runAction, onForecastUpdated,
}: Props) {
    const [tripsOpen, setTripsOpen] = useState(true);
    const [trips, setTrips] = useState<TripForecast[] | null>(null);
    const [requestedDate, setRequestedDate] = useState<string | null>(null);
    const [selectedDate, setSelectedDate] = useState<string | null>(null);
    const [mapHome, setMapHome] = useState<LatLng | null>(null);
    const [mapStops, setMapStops] = useState<TransientMapStop[]>([]);
    const [mapReady, setMapReady] = useState(false);
    const [ignoringTripId, setIgnoringTripId] = useState<number | null>(null);
    const [ignoreLabel, setIgnoreLabel] = useState('');

    useEffect(() => {
        if (!tripsOpen || !forecast.hasCalendars) return;
        const controller = new AbortController();
        const { signal } = controller;

        async function refresh() {
            const data = await loadTrips(siteId, signal);
            if (signal.aborted) return;
            const carTrips = data.trips.filter(t => t.vehicleJobId === selectedJobId);
            const dates = tripDays(carTrips);
            const routed = carTrips.find(t => !t.excluded && !t.skipReason && t.distanceMiles != null);
            const date = requestedDate && dates.includes(requestedDate) ? requestedDate : routed?.date ?? dates[0] ?? null;

            setError(previous => previous === tripLoadError ? null : previous);
            setTrips(carTrips);
            setSelectedDate(date);
            setMapReady(false);
            setMapStops([]);
            setMapHome(data.home);
            if (!date) return;

            // The list remains usable if optional map data is unavailable or malformed.
            const map = await loadStops(siteId, selectedJobId, date, signal).catch(() => null);
            if (signal.aborted || !map) return;
            setMapHome(map.home);
            setMapStops(map.stops);
        }

        void refresh().catch(() => {
            if (signal.aborted) return;
            setTrips(null);
            setMapStops([]);
            setSelectedDate(null);
            setError(tripLoadError);
        });
        return () => controller.abort();
    }, [tripsOpen, forecast.hasCalendars, forecast.generatedAt, siteId, selectedJobId, requestedDate, setError]);

    function applyChanges(data: { trips: TripForecast[]; forecast: EvCalendarForecastDTO }) {
        setTrips(data.trips.filter(t => t.vehicleJobId === selectedJobId));
        onForecastUpdated(data.forecast);
    }

    function handleToggleExcludeTrip(trip: TripForecast) {
        return runAction('Could not update trip.', async () => applyChanges(await toggleExcluded(siteId, trip)));
    }

    function handleIgnoreTripLocation(tripId: number) {
        const label = ignoreLabel.trim();
        if (!label) return;
        return runAction('Could not ignore location.', async () => {
            const data = await ignorePlace(siteId, tripId, label);
            setIgnoringTripId(null);
            setIgnoreLabel('');
            applyChanges(data);
        });
    }

    const tripDates = tripDays(trips ?? []);
    const dayTrips = trips && selectedDate ? trips.filter(t => t.date === selectedDate) : (trips ?? []);

    return (
        <details
            open={tripsOpen}
            onToggle={e => setTripsOpen((e.currentTarget as HTMLDetailsElement).open)}
            className="rounded-xl border border-slate-200 dark:border-slate-800"
        >
            <summary
                tabIndex={0}
                className="cursor-pointer px-3 py-2 text-sm font-medium text-slate-900 dark:text-slate-100"
            >
                Upcoming Trips{trips ? ` (${trips.length})` : null}
            </summary>
            <div className="space-y-3 border-t border-slate-200 p-3 dark:border-slate-800">
                {tripDates.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5" role="group" aria-label="Trip days">
                        {tripDates.map(date => (
                            <Button
                                key={date}
                                type="button"
                                size="sm"
                                variant={selectedDate === date ? 'primary' : 'outline'}
                                aria-pressed={selectedDate === date}
                                onClick={() => {
                                    if (selectedDate === date && (!requestedDate || requestedDate === date)) return;
                                    setMapReady(false);
                                    setMapStops([]);
                                    setRequestedDate(date);
                                }}
                            >
                                {date}
                            </Button>
                        ))}
                    </div>
                ) : null}

                {selectedDate ? (
                    <div className={mapStops.length ? 'grid grid-cols-1 gap-4 lg:grid-cols-2' : undefined}>
                        {mapStops.length > 0 && <EvTripsMapKitView
                            siteId={siteId}
                            selectedDate={selectedDate}
                            home={mapHome}
                            stops={mapStops}
                            onMapStatusChange={setMapReady}
                        />}
                        <ul className="space-y-2" aria-label="Planned trips">
                            {dayTrips.map(trip => (
                                <li
                                    key={trip.id}
                                    className="rounded-lg border border-slate-200 p-2.5 text-xs dark:border-slate-700"
                                >
                                    <div className="flex flex-wrap items-start justify-between gap-2">
                                        <div className="space-y-0.5">
                                            <div className={`font-medium ${trip.excluded ? 'line-through text-slate-500 dark:text-slate-400' : 'text-slate-900 dark:text-slate-100'}`}>
                                                {trip.displayTitle}
                                            </div>
                                            <div className="text-slate-600 dark:text-slate-300">
                                                {new Date(trip.startAt).toLocaleTimeString([], {
                                                    timeZone: forecast.timeZone,
                                                    hour: 'numeric',
                                                    minute: '2-digit',
                                                })}
                                                {trip.chainedFromPrevious ? ' · Chained' : ''}
                                                {trip.skipReason === 'over_driving_limit' ? ' · Skipped · over driving limit' : ''}
                                                {trip.skipReason === 'location_not_found' ? ' · Skipped · location not found' : ''}
                                                {mapReady && mapStops.some(stop => stop.eventUidHash === trip.eventUidHash) && !trip.excluded && !trip.skipReason && trip.distanceMiles !== null ? (
                                                    <> · about {Math.round(trip.distanceMiles)} mi{trip.estimatedWallKwh !== null ? ` · about ${Math.round(trip.estimatedWallKwh)} kWh` : ''}</>
                                                ) : null}
                                            </div>
                                        </div>
                                        <div className="flex flex-wrap gap-1.5">
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="outline"
                                                disabled={busy}
                                                onClick={() => void handleToggleExcludeTrip(trip)}
                                            >
                                                {trip.excluded ? 'Include' : 'Exclude'}
                                            </Button>
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="secondary"
                                                disabled={busy}
                                                onClick={() => {
                                                    setIgnoringTripId(ignoringTripId === trip.id ? null : trip.id);
                                                    setIgnoreLabel(trip.displayTitle);
                                                }}
                                            >
                                                Ignore Place
                                            </Button>
                                        </div>
                                    </div>
                                    {ignoringTripId === trip.id ? (
                                        <div className="mt-2 flex flex-wrap items-center gap-2 border-t border-slate-200 pt-2 dark:border-slate-700">
                                            <input
                                                tabIndex={0}
                                                type="text"
                                                maxLength={60}
                                                aria-label="Ignored place label"
                                                value={ignoreLabel}
                                                onChange={e => setIgnoreLabel(e.target.value)}
                                                placeholder="Label (e.g. Office)"
                                                className="flex-1 rounded border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-600 dark:bg-slate-900 dark:text-slate-100"
                                            />
                                            <Button
                                                type="button"
                                                size="sm"
                                                disabled={busy || !ignoreLabel.trim()}
                                                onClick={() => void handleIgnoreTripLocation(trip.id)}
                                            >
                                                Confirm Ignore
                                            </Button>
                                        </div>
                                    ) : null}
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : (
                    <p className="text-xs text-slate-600 dark:text-slate-300">
                        {trips ? 'No upcoming calendar trips for this car.' : error ? null : 'Loading trips…'}
                    </p>
                )}
            </div>
        </details>
    );
}
