'use client';

import { CROSSOVER_MI_PER_KWH, formatEfficiency } from '@/lib/ev-calendar/efficiency-units';
import type { SiteLoadProfile } from '@/features/smart-shift/domain/jobs';
import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { TransientMapStop } from '@/lib/ev-calendar/calendar-sync-service';
import type { EvCalendarForecastDTO } from '@/lib/ev-calendar/ev-calendar-forecast-service';
import type { TripForecast } from '@/lib/ev-calendar/ev-calendar-repo';
import {
    formatCharge1Summary,
    needsSeparateStopWarning,
    formatCharge2Summary,
    formatDetectedChargeBanner,
} from '@/lib/ev-calendar/forecast-presentation';
import type { LatLng } from '@/lib/ev-calendar/trip-chainer';
import { siteSettingsHref } from '@/lib/site-settings';
import { EvTripsMapKitView } from './EvTripsMapKitView';

interface EvCalendarForecastCardProps {
    siteId: string;
    selectedJobId: string;
    efficiencyMiPerKwh?: number | null;
    updatingCar?: boolean;
    onEditEfficiency: () => void;
    forecast: EvCalendarForecastDTO;
    onRetry?: () => Promise<'idle' | 'failed' | 'stale'>;
    onConfirmingCharge?: (pending: boolean) => void;
    onForecastUpdated: (next: EvCalendarForecastDTO, jobs?: SiteLoadProfile[], confirmedJobId?: string) => void;
}

export function EvCalendarForecastCard(props: EvCalendarForecastCardProps) {
    if (props.forecast.hasStaleTripEstimates) {
        return <StaleForecast siteId={props.siteId} onRetry={props.onRetry} />;
    }
    return <CurrentEvCalendarForecastCard {...props} />;
}

function StaleForecast({ siteId, onRetry }: Pick<EvCalendarForecastCardProps, 'siteId' | 'onRetry'>) {
    const [status, setStatus] = useState<'idle' | 'checking' | 'failed' | 'stale'>('idle');
    const retry = async () => {
        if (!onRetry || status === 'checking') return;
        setStatus('checking');
        setStatus(await onRetry());
    };
    return (
        <SectionCard>
            <p role="status">
                Trip estimates need an update. Charging plans will return after the calendars sync.
                {status === 'stale' && ' Updated estimates are still unavailable. Try again later.'}
                {status === 'failed' && ' Could not check for updates. Please retry.'}
            </p>
            <div className="mt-2 flex items-center gap-3">
                {onRetry && (
                    <Button type="button" size="sm" variant="outline" disabled={status === 'checking'} onClick={retry}>
                        {status === 'checking' ? 'Checking…' : 'Retry'}
                    </Button>
                )}
                <Link tabIndex={0} href={siteSettingsHref(siteId, 'ev-calendars')} className="text-sm underline">
                    EV Calendars
                </Link>
            </div>
        </SectionCard>
    );
}

function CurrentEvCalendarForecastCard({
    siteId,
    selectedJobId,
    efficiencyMiPerKwh,
    updatingCar,
    onEditEfficiency,
    forecast,
    onConfirmingCharge,
    onForecastUpdated,
}: EvCalendarForecastCardProps) {
    const vehiclePlan = forecast.vehicles.find(v => v.vehicleJobId === selectedJobId) ?? null;
    const firstCharge = vehiclePlan?.charge1 ?? vehiclePlan?.stopCharge;
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [detectedCarOverride, setDetectedCarOverride] = useState<{ endedAt: string; carId: string } | null>(null);
    const [tripsOpen, setTripsOpen] = useState(true);
    const [trips, setTrips] = useState<TripForecast[] | null>(null);
    const [requestedDate, setRequestedDate] = useState<string | null>(null);
    const [selectedDate, setSelectedDate] = useState<string | null>(null);
    const [mapHome, setMapHome] = useState<LatLng | null>(null);
    const [mapStops, setMapStops] = useState<TransientMapStop[]>([]);
    const [mapReady, setMapReady] = useState(false);
    const [ignoringTripId, setIgnoringTripId] = useState<number | null>(null);
    const [ignoreLabel, setIgnoreLabel] = useState('');

    const detectedCarId =
        forecast.detectedCharge && detectedCarOverride?.endedAt === forecast.detectedCharge.chargeEndedAt
            ? detectedCarOverride.carId
            : (forecast.detectedCharge?.vehicleJobId ?? selectedJobId);

    const fetchTripsAndStops = useCallback(async (preferredDate: string | null, isCancelled?: () => boolean) => {
        const tripsRes = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/trips`, {
            cache: 'no-store',
        });
        if (isCancelled?.()) return;
        if (!tripsRes.ok) throw new Error('Could not load upcoming trips.');
        const tripsData = (await tripsRes.json()) as { trips: TripForecast[]; home: LatLng | null };
        if (isCancelled?.()) return;
        const carTrips = tripsData.trips.filter(t => t.vehicleJobId === selectedJobId);
        const dates = Array.from(new Set(carTrips.map(t => t.date))).sort();
        const firstRouted = carTrips.find(t => !t.excluded && !t.skipReason && t.distanceMiles != null);
        const activeDate = preferredDate && dates.includes(preferredDate) ? preferredDate : (firstRouted?.date ?? dates[0] ?? null);

        setError(previous => previous === 'Could not load upcoming trips.' ? null : previous);
        setTrips(carTrips);
        setSelectedDate(activeDate);
        setMapReady(false);
        setMapStops([]);
        setMapHome(tripsData.home);
        if (!activeDate) return;

        // Map data is optional. A failed request or malformed response must leave the list intact.
        try {
            const response = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/ev-calendar/map-stops?date=${encodeURIComponent(activeDate)}`,
                { cache: 'no-store' },
            );
            if (!response.ok || isCancelled?.()) return;
            const data = (await response.json()) as { home: LatLng | null; stops: TransientMapStop[] };
            if (isCancelled?.()) return;
            const stops = data.stops.filter(stop => stop.vehicleJobId === selectedJobId && stop.date === activeDate);
            setMapHome(data.home);
            setMapStops(stops);
        } catch {
            // The previous map was cleared before this request.
        }
    }, [siteId, selectedJobId]);

    useEffect(() => {
        if (!tripsOpen || !forecast.hasCalendars) return;
        let cancelled = false;
        void Promise.resolve().then(() => fetchTripsAndStops(requestedDate, () => cancelled)).catch(() => {
            if (!cancelled) {
                setTrips(null);
                setMapStops([]);
                setSelectedDate(null);
                setError('Could not load upcoming trips.');
            }
        });
        return () => {
            cancelled = true;
        };
    }, [tripsOpen, forecast.hasCalendars, selectedJobId, forecast.generatedAt, fetchTripsAndStops, requestedDate]);

    const handleSyncNow = async () => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/sync`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ force: true }),
            });
            if (!res.ok) throw new Error('Could not refresh calendar trips.');
            const data = (await res.json()) as { forecast: EvCalendarForecastDTO };
            onForecastUpdated(data.forecast);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not refresh calendar trips.');
        } finally {
            setBusy(false);
        }
    };

    const handleConfirmDetectedCharge = async () => {
        const prompt = forecast.detectedCharge;
        if (!prompt) return;
        const candidate = prompt.candidates.find(c => c.vehicleJobId === detectedCarId) ?? prompt.candidates[0];
        if (!candidate) return;
        onConfirmingCharge?.(true);
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/soc`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'confirm_charge',
                    vehicleJobId: candidate.vehicleJobId,
                    socPct: candidate.estimatedSocPct,
                    chargeEndedAt: prompt.chargeEndedAt,
                }),
            });
            if (!res.ok) throw new Error('Could not update battery charge.');
            const data = (await res.json()) as {
                forecast: EvCalendarForecastDTO;
                jobs: SiteLoadProfile[];
                snapshot: { vehicleJobId: string } | null;
            };
            // A superseded detection also returns 200, with no committed snapshot.
            const confirmed = data.snapshot?.vehicleJobId === candidate.vehicleJobId;
            onForecastUpdated(data.forecast, data.jobs, confirmed ? candidate.vehicleJobId : undefined);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not update battery charge.');
        } finally {
            onConfirmingCharge?.(false);
            setBusy(false);
        }
    };

    const handleDismissDetectedCharge = async () => {
        const prompt = forecast.detectedCharge;
        if (!prompt) return;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/soc`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'dismiss_charge', chargeEndedAt: prompt.chargeEndedAt }),
            });
            if (!res.ok) throw new Error('Could not dismiss charge prompt.');
            const data = (await res.json()) as { forecast: EvCalendarForecastDTO };
            onForecastUpdated(data.forecast);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not dismiss charge prompt.');
        } finally {
            setBusy(false);
        }
    };

    const handleToggleExcludeTrip = async (trip: TripForecast) => {
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(
                `/api/site/${encodeURIComponent(siteId)}/ev-calendar/trips/${trip.id}`,
                {
                    method: 'PATCH',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ excluded: !trip.excluded }),
                },
            );
            if (!res.ok) throw new Error('Could not update trip.');
            const data = (await res.json()) as { trips: TripForecast[]; forecast: EvCalendarForecastDTO };
            setTrips(data.trips.filter(t => t.vehicleJobId === selectedJobId));
            onForecastUpdated(data.forecast);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not update trip.');
        } finally {
            setBusy(false);
        }
    };

    const handleIgnoreTripLocation = async (tripId: number) => {
        const trimmed = ignoreLabel.trim();
        if (!trimmed) return;
        setBusy(true);
        setError(null);
        try {
            const res = await fetch(`/api/site/${encodeURIComponent(siteId)}/ev-calendar/ignored-locations`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ tripId, label: trimmed }),
            });
            if (!res.ok) throw new Error('Could not ignore location.');
            const data = (await res.json()) as { trips: TripForecast[]; forecast: EvCalendarForecastDTO };
            setIgnoringTripId(null);
            setIgnoreLabel('');
            setTrips(data.trips.filter(t => t.vehicleJobId === selectedJobId));
            onForecastUpdated(data.forecast);
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not ignore location.');
        } finally {
            setBusy(false);
        }
    };

    if (!forecast.hasCalendars && !forecast.detectedCharge) {
        return (
            <SectionCard>
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                    <p className="text-slate-600 dark:text-slate-300">
                        Connect a calendar to forecast upcoming drives and plan your next 2 charges.
                    </p>
                    <Link
                        tabIndex={0}
                        href={siteSettingsHref(siteId, 'ev-calendars')}
                        className="font-medium text-blue-700 hover:underline dark:text-blue-300"
                    >
                        Connect Calendar →
                    </Link>
                </div>
            </SectionCard>
        );
    }

    const activeCandidate = forecast.detectedCharge?.candidates.find(c => c.vehicleJobId === detectedCarId)
        ?? forecast.detectedCharge?.candidates[0];
    const tripDates = trips ? Array.from(new Set(trips.map(t => t.date))).sort() : [];
    const dayTrips = trips && selectedDate ? trips.filter(t => t.date === selectedDate) : (trips ?? []);

    return (
        <SectionCard>
            <div className="space-y-4">
                {forecast.calendarSummary && (
                    <p role="status" className="text-sm text-slate-700 dark:text-slate-300">
                        {forecast.calendarSummary}
                    </p>
                )}
                {forecast.detectedCharge && activeCandidate ? (
                    <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-3 dark:border-blue-900/60 dark:bg-blue-950/40">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="space-y-1">
                                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                    {formatDetectedChargeBanner({
                                        ...forecast.detectedCharge,
                                        vehicleJobId: activeCandidate.vehicleJobId,
                                        vehicleName: activeCandidate.vehicleName,
                                        estimatedSocPct: activeCandidate.estimatedSocPct,
                                    })}
                                </p>
                                {forecast.detectedCharge.candidates.length > 1 ? (
                                    <div className="flex items-center gap-2 text-xs">
                                        <label htmlFor="detected-charge-car" className="text-slate-700 dark:text-slate-300">
                                            Car:
                                        </label>
                                        <select
                                            id="detected-charge-car"
                                            tabIndex={0}
                                            value={activeCandidate.vehicleJobId}
                                            onChange={e => setDetectedCarOverride({
                                                endedAt: forecast.detectedCharge!.chargeEndedAt,
                                                carId: e.target.value,
                                            })}
                                            className="rounded-md border border-slate-300 bg-white px-2 py-1 text-xs text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                                        >
                                            {forecast.detectedCharge.candidates.map(c => (
                                                <option key={c.vehicleJobId} value={c.vehicleJobId}>
                                                    {c.vehicleName} ({c.estimatedSocPct}%)
                                                </option>
                                            ))}
                                        </select>
                                    </div>
                                ) : null}
                            </div>
                            <div className="flex items-center gap-2">
                                <Button type="button" size="sm" disabled={updatingCar || busy} onClick={() => void handleConfirmDetectedCharge()}>
                                    Update to {activeCandidate.estimatedSocPct}%
                                </Button>
                                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => void handleDismissDetectedCharge()}>
                                    Dismiss
                                </Button>
                            </div>
                        </div>
                    </div>
                ) : null}

                {error ? (
                    <p role="alert" className="text-xs text-red-700 dark:text-red-300">
                        {error}
                    </p>
                ) : null}

                {forecast.hasCalendars || vehiclePlan ? (
                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div>
                                <h3 className="text-base font-semibold text-slate-900 dark:text-slate-100">
                                    Upcoming Driving
                                </h3>
                                <p className="text-xs text-slate-600 dark:text-slate-300">
                                    {vehiclePlan && vehiclePlan.status !== 'missing_efficiency'
                                        ? `Next 10 days: about ${Math.round(vehiclePlan.total10DayWallKwh)} kWh planned`
                                        : null}
                                </p>
                                {vehiclePlan?.temperatureAdjusted && (
                                    <p className="text-xs text-slate-600 dark:text-slate-300">
                                        The forecast temperature at home raises estimated battery use.{' '}
                                        <a tabIndex={0} className="underline" href="https://open-meteo.com/">Forecast by Open-Meteo</a>
                                    </p>
                                )}
                            </div>
                            <div className="flex items-center gap-2">
                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void handleSyncNow()}>
                                    {busy ? 'Syncing…' : 'Refresh Trips'}
                                </Button>
                                <Link
                                    tabIndex={0}
                                    href={siteSettingsHref(siteId, 'ev-calendars')}
                                    className="text-xs font-medium text-blue-700 hover:underline dark:text-blue-300"
                                >
                                    Calendars
                                </Link>
                            </div>
                        </div>

                        {forecast.hasCalendars && efficiencyMiPerKwh == null ? (
                            <Button type="button" variant="outline" disabled={updatingCar || busy} onClick={onEditEfficiency} className="h-auto whitespace-normal text-left">
                                We estimate driving efficiency at {formatEfficiency(CROSSOVER_MI_PER_KWH, 'mi_per_kwh')}. Set your car’s efficiency
                            </Button>
                        ) : null}

                        {!vehiclePlan || vehiclePlan.status === 'missing_efficiency' ? null : vehiclePlan.status === 'covered' ? (
                            <p className="text-sm text-slate-700 dark:text-slate-200">
                                Enough charge for the next 10 days without dipping below your comfort floor.
                            </p>
                        ) : vehiclePlan.status === 'no_driving' ? (
                            <p className="text-sm text-slate-700 dark:text-slate-200">
                                No planned drives found in the next 10 days.
                            </p>
                        ) : vehiclePlan.status === 'missing_tariff' ? (
                            <p className="text-sm text-slate-700 dark:text-slate-200">
                                Add a rate plan to see the cheapest charge windows for your upcoming drives.
                            </p>
                        ) : vehiclePlan.status === 'insufficient_time' ? (
                            <p className="text-sm text-amber-800 dark:text-amber-300">
                                Not enough time to charge before your next trip at this charging level. Start charging now if you can.
                            </p>
                        ) : vehiclePlan.status === 'exceeds_capacity' && !firstCharge ? (
                            <p className="text-sm text-amber-800 dark:text-amber-300">
                                Planned driving on your next trip day exceeds a full battery charge above your comfort floor. Plan a public fast charge along the way.
                            </p>
                        ) : (
                            <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/80 p-3 dark:border-slate-800 dark:bg-slate-900/60">
                                {firstCharge ? (
                                    <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                        {formatCharge1Summary(
                                            firstCharge,
                                            forecast.generatedAt,
                                            forecast.timeZone,
                                            forecast.currencyCode,
                                        )}
                                    </p>
                                ) : null}
                                {vehiclePlan.avoidedChargeNote ? (
                                    <p className="text-xs text-emerald-700 dark:text-emerald-300">
                                        {vehiclePlan.avoidedChargeNote}
                                    </p>
                                ) : null}
                                {[vehiclePlan.charge2, ...vehiclePlan.additionalCharges ?? []].map(charge => charge && (
                                    <p key={charge.startAt} className="text-xs text-slate-700 dark:text-slate-300">
                                        {formatCharge2Summary(charge, forecast.generatedAt, forecast.timeZone)}
                                    </p>
                                ))}
                                {needsSeparateStopWarning(vehiclePlan) && (
                                    <p className="text-sm text-amber-800 dark:text-amber-300">
                                        Plan a charging stop along the way.
                                    </p>
                                )}
                            </div>
                        )}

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
                    </div>
                ) : null}
            </div>
        </SectionCard>
    );
}
