import type { CalendarSubscription, IgnoredLocation } from '../contracts/calendar';
import { endpoint } from './calendar-endpoint';

export interface CalendarSettings {
    subscriptions: CalendarSubscription[];
    ignoredLocations: IgnoredLocation[];
    shared?: { members: string[]; integrations: string[]; trips: { departure: string; vehicle: string; energy: number }[] };
}

export async function loadSettings(siteId: string, signal: AbortSignal): Promise<CalendarSettings> {
    const response = await fetch(endpoint(siteId, 'subscriptions'), { signal, cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load EV calendars.');
    return response.json();
}

export type SubscriptionDraft = { label: string; taggedOnly: boolean; maxRoundTripMiles: string };
type Change =
    | { method: 'POST'; fields: SubscriptionDraft; url: string }
    | { method: 'PATCH'; fields: SubscriptionDraft; id: string }
    | { method: 'DELETE'; id: string };

export const failure = {
    POST: 'Could not add calendar.',
    PATCH: 'Could not update calendar.',
    DELETE: 'Could not remove calendar.',
    sync: 'Could not sync calendars.',
    forget: 'Could not remove ignored place.',
};

export async function changeSubscription(siteId: string, change: Change): Promise<CalendarSubscription[]> {
    const path = change.method === 'POST' ? 'subscriptions' : `subscriptions/${encodeURIComponent(change.id)}`;
    const init: RequestInit = { method: change.method };
    if (change.method !== 'DELETE') {
        const { label, taggedOnly, maxRoundTripMiles } = change.fields;
        init.headers = { 'Content-Type': 'application/json' };
        init.body = JSON.stringify({
            label: label.trim(),
            ...(change.method === 'POST' && { url: change.url.trim() }),
            taggedOnly,
            maxRoundTripMiles: Number(maxRoundTripMiles),
        });
    }
    const response = await fetch(endpoint(siteId, path), init);
    const data: { error?: string; subscriptions?: CalendarSubscription[] } = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(data.error || failure[change.method]);
    return data.subscriptions ?? [];
}

export async function removeIgnored(siteId: string, id: number): Promise<IgnoredLocation[]> {
    const response = await fetch(endpoint(siteId, `ignored-locations/${id}`), { method: 'DELETE' });
    if (!response.ok) throw new Error(failure.forget);
    return (await response.json()).ignoredLocations;
}
