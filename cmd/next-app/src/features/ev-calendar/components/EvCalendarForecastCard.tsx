'use client';

import { CROSSOVER_MI_PER_KWH, formatEfficiency } from '@/features/load-planning/domain/efficiency-units';
import type { SiteLoadProfile } from '@/features/load-planning/domain/jobs';
import Link from 'next/link';
import { useState } from 'react';
import { confirmCharge, dismissCharge, syncCalendar } from './forecast-client';
import { UpcomingTrips } from './UpcomingTrips';
import { Button } from '@/components/ui/Button';
import { SectionCard } from '@/components/ui/SectionCard';
import type { EvCalendarForecastDTO } from '../contracts/forecast';
import {
    formatCharge1Summary,
    needsSeparateStopWarning,
    formatCharge2Summary,
    formatDetectedChargeBanner,
} from '../presentation/forecast-presentation';
import { siteSettingsHref } from '@/lib/site-settings';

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

    const detectedCarId =
        forecast.detectedCharge && detectedCarOverride?.endedAt === forecast.detectedCharge.chargeEndedAt
            ? detectedCarOverride.carId
            : (forecast.detectedCharge?.vehicleJobId ?? selectedJobId);

    const activeCandidate = forecast.detectedCharge?.candidates.find(c => c.vehicleJobId === detectedCarId)
        ?? forecast.detectedCharge?.candidates[0];

    async function runAction(message: string, action: () => Promise<void>) {
        setBusy(true);
        setError(null);
        try {
            await action();
        } catch (err) {
            setError(err instanceof Error ? err.message : message);
        } finally {
            setBusy(false);
        }
    }

    function handleSyncNow() {
        const message = 'Could not refresh calendar trips.';
        return runAction(message, async () => {
            const data = await syncCalendar(siteId, message);
            onForecastUpdated(data.forecast);
        });
    }

    async function handleConfirmDetectedCharge() {
        const prompt = forecast.detectedCharge;
        if (!prompt || !activeCandidate) return;
        const { vehicleJobId, estimatedSocPct } = activeCandidate;
        onConfirmingCharge?.(true);
        try {
            await runAction('Could not update battery charge.', async () => {
                const data = await confirmCharge(siteId, vehicleJobId, estimatedSocPct, prompt.chargeEndedAt);
                // A superseded detection returns 200 without a committed snapshot.
                const confirmed = data.snapshot?.vehicleJobId === vehicleJobId;
                onForecastUpdated(data.forecast, data.jobs, confirmed ? vehicleJobId : undefined);
            });
        } finally {
            onConfirmingCharge?.(false);
        }
    }

    function handleDismissDetectedCharge() {
        const prompt = forecast.detectedCharge;
        if (!prompt) return;
        return runAction('Could not dismiss charge prompt.', async () => {
            const data = await dismissCharge(siteId, prompt.chargeEndedAt);
            onForecastUpdated(data.forecast);
        });
    }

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

                        <UpcomingTrips
                            key={JSON.stringify([siteId, selectedJobId])}
                            siteId={siteId}
                            selectedJobId={selectedJobId}
                            forecast={forecast}
                            busy={busy}
                            error={error}
                            setError={setError}
                            runAction={runAction}
                            onForecastUpdated={onForecastUpdated}
                        />
                    </div>
                ) : null}
            </div>
        </SectionCard>
    );
}
