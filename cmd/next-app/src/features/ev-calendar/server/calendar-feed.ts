import { attributeTrips, type CalendarCar } from './calendar-trips';
import type { CalendarSubscriptionForSync, SiteForecastBasis } from './ev-calendar-repo';
import { IcsFetchError, type fetchIcs, type IcsFetchErrorCode } from './ics-fetch';
import { parseIcs } from './ics-parse';
import type { CalendarWindow } from './calendar-window';
import { expandEvents } from './ics-recurrence';

type Fetched =
    | { kind: 'body'; body: string; etag: string | null; lastModified: string | null }
    | { kind: 'not_modified' }
    | { kind: 'failed'; status: IcsFetchErrorCode | 'not_calendar' };

export async function fetchCalendar(
    deps: { fetchIcs: typeof fetchIcs },
    subscription: CalendarSubscriptionForSync,
    useValidators: boolean,
): Promise<Fetched> {
    try {
        const fetched = await deps.fetchIcs(subscription.url, useValidators
            ? { etag: subscription.etag, lastModified: subscription.lastModified }
            : {});
        if (fetched.status === 'not_modified') return { kind: 'not_modified' };
        if (!/BEGIN:VCALENDAR/i.test(fetched.body)) return { kind: 'failed', status: 'not_calendar' };
        return { kind: 'body', body: fetched.body, etag: fetched.etag, lastModified: fetched.lastModified };
    } catch (error) {
        if (error instanceof IcsFetchError) return { kind: 'failed', status: error.code };
        throw error;
    }
}

// Parsing depends on the feed and time window. Attribution also depends on
// editable ignored locations, so repeat only that part after a conflicting edit.
export function expandFeed(body: string, window: CalendarWindow) {
    const parsed = parseIcs(body, { windowStart: window.start });
    return { eventCount: parsed.events.length, ...expandEvents(parsed.events, window) };
}

export function attributeFeed(
    siteId: string,
    subscription: Pick<CalendarSubscriptionForSync, 'id' | 'createdByEmail' | 'taggedOnly'>,
    feed: ReturnType<typeof expandFeed>,
    cars: readonly CalendarCar[],
    basis: Pick<SiteForecastBasis, 'ignoredBySubscription' | 'ignoredLocationHashes'>,
    memberEmails: readonly string[],
) {
    return attributeTrips(feed.instances, {
        siteId, subscriptionId: subscription.id, cars, taggedOnly: subscription.taggedOnly,
        ignoredLocationHashes: basis.ignoredBySubscription
            ? basis.ignoredBySubscription.get(subscription.id) ?? new Set<string>()
            : basis.ignoredLocationHashes,
        ownerEmails: subscription.createdByEmail ? [subscription.createdByEmail] : memberEmails,
    });
}

// Chaining spans feeds. Once any body changes, every unchanged feed must
// supply its events too. Keep the original order even when reads finish out of order.
export async function fetchCalendarBatch(
    deps: { fetchIcs: typeof fetchIcs },
    subscriptions: readonly CalendarSubscriptionForSync[],
    parsedToday: (subscription: CalendarSubscriptionForSync) => boolean,
    force: boolean,
) {
    const feeds = await Promise.all(subscriptions.map(async subscription => {
        const current = parsedToday(subscription);
        const result = await fetchCalendar(deps, subscription, current && !force);
        return { subscription, current, result };
    }));
    if (!feeds.some(feed => feed.result.kind === 'body')) {
        return { feeds, action: 'unchanged' as const };
    }

    await Promise.all(feeds.map(async feed => {
        if (feed.result.kind === 'not_modified') {
            feed.result = await fetchCalendar(deps, feed.subscription, false);
        }
    }));
    // A failed current feed is part of today's chain. Preserve the whole
    // forecast. A failed older feed can be cleared without freezing the rest.
    const blocked = feeds.some(feed => feed.current && feed.result.kind === 'failed');
    return { feeds, action: blocked ? 'wait' as const : 'plan' as const };
}
