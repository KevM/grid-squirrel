'use client';

import { SubscriptionFields, emptySubscription } from './SubscriptionFields';
import { type SubscriptionDraft, changeSubscription, failure, loadSettings, removeIgnored, type CalendarSettings } from './settings-client';
import { syncCalendar } from './forecast-client';
import { CALENDAR_SHARING_NOTICE } from '../presentation/sharing-notice';
import { useEffect, useId, useState, type FormEvent } from 'react';
import { Button } from '@/components/ui/Button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/Card';
import { Input, Label } from '@/components/ui/Form';
import type { CalendarSubscription, IgnoredLocation } from '../contracts/calendar';

interface EvCalendarSettingsProps {
    siteId: string;
}

export function EvCalendarSettings({ siteId }: EvCalendarSettingsProps) {
    return <SiteCalendarSettings key={siteId} siteId={siteId} />;
}

function SiteCalendarSettings({ siteId }: EvCalendarSettingsProps) {
    const [shared, setShared] = useState<CalendarSettings['shared']>();
    const [subscriptions, setSubscriptions] = useState<CalendarSubscription[] | null>(null);
    const [ignoredLocations, setIgnoredLocations] = useState<IgnoredLocation[]>([]);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [statusMessage, setStatusMessage] = useState<string | null>(null);

    const [draft, setDraft] = useState(emptySubscription);
    const [url, setUrl] = useState('');
    const [editing, setEditing] = useState<{ id: string; fields: SubscriptionDraft } | null>(null);
    const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

    const fieldId = useId();

    useEffect(() => {
        const controller = new AbortController();
        loadSettings(siteId, controller.signal)
            .then(data => {
                if (controller.signal.aborted) return;
                setShared(data.shared);
                setSubscriptions(data.subscriptions);
                setIgnoredLocations(data.ignoredLocations);
            })
            .catch(() => {
                if (!controller.signal.aborted) {
                    setError('Could not load EV calendars.');
                }
            });
        return () => controller.abort();
    }, [siteId]);

    useEffect(() => {
        const first = shared?.trips[0];
        if (!first) return;
        const departure = Date.parse(first.departure);
        let timer: ReturnType<typeof setTimeout>;
        function expire() {
            const now = Date.now();
            if (departure > now) {
                timer = setTimeout(expire, Math.min(departure - now, 2_147_483_647));
                return;
            }
            setShared(current => {
                if (!current) return current;
                const trips = current.trips.filter(trip => Date.parse(trip.departure) > now);
                return trips.length === current.trips.length ? current : { ...current, trips };
            });
        }
        timer = setTimeout(expire, 0);
        return () => clearTimeout(timer);
    }, [shared]);

    async function run(action: keyof typeof failure, task: () => Promise<void>) {
        setBusy(true);
        setError(null);
        if (action !== 'forget') setStatusMessage(null);
        try {
            await task();
        } catch (err) {
            setError(err instanceof Error ? err.message : failure[action]);
        } finally {
            setBusy(false);
        }
    }

    const handleAdd = (event: FormEvent) => {
        event.preventDefault();
        return run('POST', async () => {
            setSubscriptions(await changeSubscription(siteId, {
                method: 'POST', url, fields: draft,
            }));
            setDraft(emptySubscription);
            setUrl('');
            setStatusMessage('Calendar added.');
        });
    };

    const startEditing = (sub: CalendarSubscription) => {
        setEditing({
            id: sub.id,
            fields: { label: sub.label, taggedOnly: sub.taggedOnly, maxRoundTripMiles: String(sub.maxRoundTripMiles) },
        });
    };

    const handleSaveEdit = () => run('PATCH', async () => {
        if (!editing) return;
        setSubscriptions(await changeSubscription(siteId, { method: 'PATCH', ...editing }));
        setEditing(null);
        setStatusMessage('Calendar updated.');
    });

    const handleDelete = (id: string) => run('DELETE', async () => {
        setSubscriptions(await changeSubscription(siteId, { method: 'DELETE', id }));
        setConfirmDeleteId(null);
        setStatusMessage('Calendar removed.');
    });

    const handleSyncNow = () => run('sync', async () => {
        const { forecast } = await syncCalendar(siteId, failure.sync);
        setSubscriptions(forecast.subscriptions);
        setStatusMessage(forecast.calendarSummary ?? 'Check the sync status for each calendar.');
    });

    const handleRemoveIgnored = (id: number) => run('forget', async () => {
        setIgnoredLocations(await removeIgnored(siteId, id));
    });

    return (
        <div className="space-y-6">
            {shared && shared.members.length > 0 && (
                <Card>
                    <CardHeader><CardTitle>Other members</CardTitle></CardHeader>
                    <CardContent className="space-y-2">
                        <p>{shared.members.join(', ')}</p>
                        {shared.integrations.length > 0 && <p>Connected by other members · {shared.integrations.join(', ')}</p>}
                        {shared.trips.map((trip, index) => (
                            <p key={index}>
                                {trip.vehicle} · Leaves {new Date(trip.departure).toLocaleString()}
                                {trip.energy !== null && ` · ${trip.energy.toFixed(1)} kWh`}
                            </p>
                        ))}
                    </CardContent>
                </Card>
            )}
            <Card>
                <CardHeader>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <CardTitle>Subscribed Calendars</CardTitle>
                            <CardDescription>
                                Connect a private `.ics` or `webcal://` calendar so Smart Shift can plan around upcoming drives. {CALENDAR_SHARING_NOTICE} Trips disappear when they end. Calendar links are encrypted at rest and never shown again after saving.
                            </CardDescription>
                        </div>
                        {subscriptions && subscriptions.length > 0 ? (
                            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void handleSyncNow()}>
                                {busy ? 'Syncing…' : 'Sync Now'}
                            </Button>
                        ) : null}
                    </div>
                </CardHeader>
                <CardContent className="space-y-4">
                    {error ? <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p> : null}
                    {statusMessage ? <p role="status" className="text-sm text-slate-700 dark:text-slate-300">{statusMessage}</p> : null}

                    {subscriptions === null ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">Loading calendars…</p>
                    ) : subscriptions.length === 0 ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">You haven’t connected a calendar yet.</p>
                    ) : (
                        <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200 dark:divide-slate-800 dark:border-slate-800">
                            {subscriptions.map(sub => (
                                <li key={sub.id} className="space-y-2 p-3">
                                    {editing?.id === sub.id ? (
                                        <div className="space-y-3">
                                            <SubscriptionFields mode="edit" value={editing.fields}
                                                onChange={fields => setEditing({ id: sub.id, fields })} />
                                            <div className="flex gap-2">
                                                <Button type="button" size="sm" disabled={busy} onClick={() => void handleSaveEdit()}>
                                                    Save
                                                </Button>
                                                <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setEditing(null)}>
                                                    Cancel
                                                </Button>
                                            </div>
                                        </div>
                                    ) : (
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <div className="space-y-0.5">
                                                <p className="text-sm font-medium text-slate-900 dark:text-slate-100">
                                                    {sub.label}
                                                </p>
                                                <p className="text-xs text-slate-600 dark:text-slate-300">
                                                    {sub.urlHost} · {sub.taggedOnly ? 'Tagged events only' : 'All driving events'} · Max {sub.maxRoundTripMiles} mi
                                                </p>
                                                {sub.lastStatus || sub.lastFetchedAt ? (
                                                    <p className="text-xs text-slate-500 dark:text-slate-400">
                                                        Status: {sub.lastStatus ?? 'pending'}
                                                        {sub.lastFetchedAt ? ` · Last checked ${new Date(sub.lastFetchedAt).toLocaleString()}` : ''}
                                                    </p>
                                                ) : null}
                                            </div>
                                            <div className="flex gap-2">
                                                <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => startEditing(sub)}>
                                                    Edit
                                                </Button>
                                                {confirmDeleteId === sub.id ? (
                                                    <Button type="button" size="sm" variant="danger" disabled={busy} onClick={() => void handleDelete(sub.id)}>
                                                        Confirm Delete
                                                    </Button>
                                                ) : (
                                                    <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setConfirmDeleteId(sub.id)}>
                                                        Remove
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    )}
                                </li>
                            ))}
                        </ul>
                    )}

                    <form onSubmit={handleAdd} className="space-y-3 border-t border-slate-200 pt-4 dark:border-slate-800">
                        <h3 className="text-sm font-medium text-slate-900 dark:text-slate-100">Add a calendar</h3>
                        <p className="text-sm text-muted-foreground">
                            {CALENDAR_SHARING_NOTICE} Apple Maps uses your saved home location and event locations to estimate drives.
                        </p>
                        <SubscriptionFields mode="create" value={draft} onChange={setDraft}>
                            <div>
                                <Label htmlFor={`${fieldId}-url`}>Calendar `.ics` URL</Label>
                                <Input
                                    id={`${fieldId}-url`}
                                    type="url"
                                    required
                                    placeholder="https:// or webcal://"
                                    value={url}
                                    onChange={e => setUrl(e.target.value)}
                                />
                            </div>
                        </SubscriptionFields>
                        <Button type="submit" disabled={busy || !draft.label.trim() || !url.trim()}>
                            {busy ? 'Adding…' : 'Add Calendar'}
                        </Button>
                    </form>
                </CardContent>
            </Card>

            <Card>
                <CardHeader>
                    <CardTitle>Ignored Places</CardTitle>
                    <CardDescription>
                        We skip events at these places. Your account keeps the label and a code derived from the address even if you remove the calendar. Choose Stop Ignoring to remove a place.
                    </CardDescription>
                </CardHeader>
                <CardContent>
                    {ignoredLocations.length === 0 ? (
                        <p className="text-sm text-slate-600 dark:text-slate-300">
                            No ignored places yet. You can ignore a recurring non-driving stop from Smart Shift’s Upcoming Trips list.
                        </p>
                    ) : (
                        <ul className="divide-y divide-slate-200 dark:divide-slate-800">
                            {ignoredLocations.map(item => (
                                <li key={item.id} className="flex items-center justify-between gap-2 py-2">
                                    <span className="text-sm text-slate-900 dark:text-slate-100">{item.label}</span>
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() => void handleRemoveIgnored(item.id)}
                                    >
                                        Stop Ignoring
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </CardContent>
            </Card>
        </div>
    );
}
