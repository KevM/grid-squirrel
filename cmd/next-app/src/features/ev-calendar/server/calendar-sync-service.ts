import type { LatLng } from '../contracts/map';
import { isPaused } from '@/lib/emergency-controls';
import { Temporal } from '@js-temporal/polyfill';
import { parsedOnSiteDay } from '../domain/calendar-refresh';
import type { SiteLoadProfile } from '@/features/smart-shift/domain/jobs';
import { SmartShiftJobsRepo } from '@/features/smart-shift/server/jobs-repo';
import { AppleMapsError, appleMapsCredentialsFromEnv, createAppleMapsClient, createAppleMapsTripRouter } from './apple-maps-client';
import type { CalendarTrip, TripExclusionReason } from './calendar-trips';
import { EvCalendarRepo, type CalendarSubscriptionForSync } from './ev-calendar-repo';
import { calendarCars } from '../domain/calendar-cars';
import type { TripForecast } from '../contracts/calendar';
import { fetchIcs, type IcsFetchErrorCode } from './ics-fetch';
import { attributeFeed, expandFeed, fetchCalendar, type Fetched } from './calendar-feed';
import { forecastWindow, type ExpansionStats } from './ics-recurrence';
import { chainDailyTrips, type PlannedTrip, type TripRouter } from './trip-chainer';

// One site's calendar sync: fetch every subscription (conditional) → parse → expand the 10-day
// window → filter and attribute to cars → chain each car's day across all calendars → replace each
// calendar's stored forecast. Chaining needs every calendar's events, so when any calendar changed,
// unchanged ones are re-read too. Every dependency is injected so Phase 2 (planner, scheduled
// refresh) can call this and tests can run it offline.

export type CalendarSyncStatus =
    | 'ok'
    | 'not_modified'
    | 'not_found'
    | 'no_home_location'
    | 'maps_unavailable'
    | 'maps_error'
    | 'maps_rate_limited'
    | 'no_cars'
    | 'not_calendar'
    /** This calendar loaded, but another one read today failed, so the site's forecast was kept. */
    | 'waiting_for_other_calendar'
    /** Exclusions or ignored places kept changing during the sync; nothing was stored. */
    | 'conflict'
    | IcsFetchErrorCode;

export interface CalendarSyncStats {
    events: number;
    instances: number;
    trips: number;
    expansion: ExpansionStats;
    excluded: Record<TripExclusionReason, number>;
}

export interface SubscriptionSyncOutcome {
    subscriptionId: string;
    status: CalendarSyncStatus;
    trips?: TripForecast[];
    stats?: CalendarSyncStats;
}

export type SiteCalendarSyncStatus =
    | 'paused'
    | 'ok'
    | 'not_modified'
    | 'fetch_failed'
    | 'no_subscriptions'
    | 'no_home_location'
    | 'no_cars'
    | 'maps_unavailable'
    | 'maps_error'
    | 'maps_rate_limited'
    | 'conflict';

export interface SiteCalendarSyncResult {
    status: SiteCalendarSyncStatus;
    subscriptions: SubscriptionSyncOutcome[];
}

export interface CalendarSyncDeps {
    repo: Pick<EvCalendarRepo,
        'listSubscriptionsForSync' | 'recordFetch' | 'getSiteContext' | 'forecastBasis' | 'replaceSiteTripForecasts'>
        & Partial<Pick<EvCalendarRepo, 'pruneFinishedTrips' | 'listTripForecasts'>>;
    listJobs(siteId: string): Promise<SiteLoadProfile[]>;
    fetchIcs: typeof fetchIcs;
    /** A router for one sync, or null when Apple Maps is not configured. */
    createRouter(home: LatLng): TripRouter | null;
    now(): Temporal.Instant;
}

export interface CalendarSyncOptions {
    /** Ignore the conditional-GET validators (for example after a car's tags change). */
    force?: boolean;
}

/** Plan-and-store attempts before giving up when the user keeps editing exclusions mid-sync. */
const MAX_PLAN_ATTEMPTS = 3;

export function defaultCalendarSyncDeps(memberId?: string): CalendarSyncDeps {
    const jobsRepo = new SmartShiftJobsRepo();
    return {
        repo: new EvCalendarRepo(undefined, undefined, memberId),
        listJobs: siteId => jobsRepo.list(siteId),
        fetchIcs,
        createRouter: home => {
            const credentials = appleMapsCredentialsFromEnv();
            return credentials ? createAppleMapsTripRouter(createAppleMapsClient({ credentials }), home) : null;
        },
        now: () => Temporal.Now.instant(),
    };
}

const globalForSync = globalThis as unknown as {
    __evCalendarInFlightSyncs?: Map<string, Promise<SiteCalendarSyncResult>>;
};
const inFlightCalendarSyncs = globalForSync.__evCalendarInFlightSyncs ?? new Map<string, Promise<SiteCalendarSyncResult>>();
globalForSync.__evCalendarInFlightSyncs = inFlightCalendarSyncs;
/**
 * Syncs every calendar on a site. Every stored trip comes from one route calculation: when a
 * calendar read earlier today fails, the previous forecast is kept and retried; when one not read
 * today fails, the rest are planned without it and its stale trips are cleared.
 *
 * Concurrent default-dependency non-forced syncs for the same site coalesce onto one in-flight
 * promise so an SSR `after()` refresh and a follow-up client refetch never duplicate ICS/Maps work.
 */
export function syncSiteCalendars(
    siteId: string,
    deps?: CalendarSyncDeps,
    options: CalendarSyncOptions = {},
): Promise<SiteCalendarSyncResult> {
    if (deps !== undefined || options.force) {
        return runSyncSiteCalendars(siteId, deps ?? defaultCalendarSyncDeps(), options);
    }
    const existing = inFlightCalendarSyncs.get(siteId);
    if (existing) return existing;
    const promise = runSyncSiteCalendars(siteId, defaultCalendarSyncDeps(), options).finally(() => {
        if (inFlightCalendarSyncs.get(siteId) === promise) {
            inFlightCalendarSyncs.delete(siteId);
        }
    });
    inFlightCalendarSyncs.set(siteId, promise);
    return promise;
}

async function runSyncSiteCalendars(
    siteId: string,
    deps: CalendarSyncDeps,
    options: CalendarSyncOptions,
): Promise<SiteCalendarSyncResult> {
    if (await isPaused('calendars_paused')) return { status: 'paused', subscriptions: [] };
    // The calendars' settings revision is read before the settings themselves, so it can only be older
    // than the snapshot planned with: an edit in between makes the plan look stale, never current.
    const calendarsRevision = (await deps.repo.forecastBasis(siteId)).calendars;
    const subscriptions = await deps.repo.listSubscriptionsForSync(siteId);
    if (subscriptions.length === 0) return { status: 'no_subscriptions', subscriptions: [] };
    const now = deps.now();
    const fetchedAt = new Date(now.epochMilliseconds);
    const recordAll = async (status: 'no_home_location' | 'no_cars' | 'maps_unavailable'): Promise<SiteCalendarSyncResult> => {
        for (const subscription of subscriptions) await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
        return { status, subscriptions: subscriptions.map(s => ({ subscriptionId: s.id, status })) };
    };

    const [context, jobs] = await Promise.all([
        deps.repo.getSiteContext(siteId),
        deps.listJobs(siteId),
    ]);
    const cars = calendarCars(jobs, 'updatedAt');
    const drivingByJob = new Map(cars.map(car => [car.jobId, car.driving]));
    const pruneCachedFinished = () => deps.repo.pruneFinishedTrips?.(siteId, fetchedAt, cars);
    if (!context?.home || cars.length === 0) {
        await pruneCachedFinished();
        return recordAll(!context?.home ? 'no_home_location' : 'no_cars');
    }
    const router = deps.createRouter(context.home);
    if (!router) {
        await pruneCachedFinished();
        return recordAll('maps_unavailable');
    }

    // The window moves every site-local day, so the first sync of a day re-reads each calendar even
    // when it has not changed. Within a day, unchanged calendars cost no parsing or Maps calls.
    const parsedToday = parsedOnSiteDay(now, context.timeZone);
    const currentFeeds = new Set(subscriptions.filter(parsedToday).map(feed => feed.id));
    const fetched = new Map<string, Fetched>(
        await Promise.all(
            subscriptions.map(async subscription => [
                subscription.id,
                await fetchCalendar(deps, subscription, currentFeeds.has(subscription.id) && !options.force),
            ] as const),
        ),
    );

    const hasBody = (feed: CalendarSubscriptionForSync) => fetched.get(feed.id)!.kind === 'body';
    if (!subscriptions.some(hasBody)) {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'not_modified';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
        }
        const allUnchanged = outcomes.every(o => o.status === 'not_modified');
        await pruneCachedFinished();
        return { status: allUnchanged ? 'not_modified' : 'fetch_failed', subscriptions: outcomes };
    }
    // Something changed: chaining needs every calendar's events, so re-read the unchanged ones in parallel.
    const unchangedSubs = subscriptions.filter(s => fetched.get(s.id)!.kind === 'not_modified');
    if (unchangedSubs.length > 0) {
        const reread = await Promise.all(
            unchangedSubs.map(async subscription => [
                subscription.id,
                await fetchCalendar(deps, subscription, false),
            ] as const),
        );
        for (const [id, result] of reread) {
            fetched.set(id, result);
        }
    }

    // Stored trips must all come from one route calculation. A calendar that was read today but failed
    // now is likely a passing failure, and its stored trips were chained with the others: keep the
    // whole forecast and retry next run (no validators advance). One not read today holds trips from
    // an older window; plan without it and clear them, so a dead link cannot freeze the forecast.
    if (subscriptions.some(s => fetched.get(s.id)!.kind === 'failed' && currentFeeds.has(s.id))) {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'waiting_for_other_calendar';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
        }
        await pruneCachedFinished();
        return { status: 'fetch_failed', subscriptions: outcomes };
    }

    const window = forecastWindow(now, context.timeZone);
    const expanded = subscriptions.flatMap(subscription => {
        const result = fetched.get(subscription.id)!;
        if (result.kind !== 'body') return [];
        return [{ subscription, expansion: expandFeed(result.body, window) }];
    });
    const limits = new Map(subscriptions.map(s => [s.id, s.maxRoundTripMiles]));
    // Calendars that failed (not read today): their planned trips are dropped, exclusions kept.
    const cleared = subscriptions.filter(s => fetched.get(s.id)!.kind === 'failed');

    // Plan against the user's current exclusions and ignored places, and store only if they are
    // unchanged at commit; otherwise re-plan. The router memoizes, so a retry costs no Maps calls.
    let stored: Map<string, TripForecast[]> | null = null;

    const matchedTags = new Map<string, string[]>();
    const stats = new Map<string, CalendarSyncStats>();
    for (let attempt = 0; attempt < MAX_PLAN_ATTEMPTS && stored === null; attempt += 1) {
        const current = await deps.repo.forecastBasis(siteId);
        // Calendar settings changed since they were read: re-planning with the old snapshot cannot
        // help. The edit cleared "parsed today", so the next sync starts over with the new settings.
        if (current.calendars !== calendarsRevision) return recordEach('conflict');
        const basis = { ...current, calendars: calendarsRevision };
        const trips: CalendarTrip[] = [];
        for (const { subscription, expansion } of expanded) {
            const attribution = attributeFeed(siteId, subscription, expansion, cars, basis, context.memberEmails);
            matchedTags.set(subscription.id, attribution.matchedTags);
            trips.push(...attribution.trips);
            stats.set(subscription.id, {
                events: expansion.eventCount,
                instances: expansion.instances.length,
                trips: attribution.trips.length,
                expansion: expansion.stats,
                excluded: attribution.excluded,
            });
        }

        // A completed stop can still be the origin of the next leg. Use the feed
        // transiently only for car-days with remaining stops, then discard ended rows.
        const dayKey = (trip: CalendarTrip) => `${trip.vehicleJobId}\0${trip.localDate}`;
        const remainingDays = new Set(trips.filter(t => t.end.epochMilliseconds > fetchedAt.getTime()).map(dayKey));
        let planned: PlannedTrip[];
        try {
            planned = await chainDailyTrips(trips.filter(t => remainingDays.has(dayKey(t))), {
                home: context.home,
                router,
                maxRoundTripMiles: trip => limits.get(trip.subscriptionId)!,
                drivingByJob,
                excludedKeys: basis.excludedKeys,
                chainOverrides: basis.chainOverrides,
            });
        } catch (error) {
            if (!(error instanceof AppleMapsError)) throw error;
            // Keep the old validators so the next run re-reads the calendars and retries routing.
            return recordEach(error.code === 'rate_limited' ? 'maps_rate_limited' : 'maps_error');
        }

        stored = await deps.repo.replaceSiteTripForecasts(siteId, basis, [
            ...expanded.map(({ subscription }) => {
                const result = fetched.get(subscription.id)!;
                return {
                    subscriptionId: subscription.id,
                    trips: planned.filter(trip => trip.subscriptionId === subscription.id
                        && trip.end.epochMilliseconds > fetchedAt.getTime()),
                    // Stored with the trips, so a later edit's invalidation is never overwritten.
                    fetch: result.kind === 'body'
                        ? {
                            status: 'ok' as const, fetchedAt, parsedAt: fetchedAt,
                            etag: result.etag, lastModified: result.lastModified,
                            matchedTags: matchedTags.get(subscription.id),
                        }
                        : undefined,
                };
            }),
            ...cleared.map(subscription => ({ subscriptionId: subscription.id, trips: null })),
        ], { now: new Date(deps.now().epochMilliseconds), cars });
    }
    // Exclusions kept changing under the sync; leave validators so the next run re-plans.
    if (stored === null) return recordEach('conflict');

    const outcomes: SubscriptionSyncOutcome[] = [];
    for (const subscription of subscriptions) {
        const result = fetched.get(subscription.id)!;
        if (result.kind !== 'body') {
            const status: CalendarSyncStatus = result.kind === 'failed' ? result.status : 'not_modified';
            await deps.repo.recordFetch(subscription.id, { status, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status });
            continue;
        }
        outcomes.push({ subscriptionId: subscription.id, status: 'ok', trips: stored.get(subscription.id) ?? [], stats: stats.get(subscription.id) });
    }
    return { status: 'ok', subscriptions: outcomes };

    /** Records `status` on every loaded calendar (failures keep their own) without storing trips. */
    async function recordEach(status: 'maps_rate_limited' | 'maps_error' | 'conflict'): Promise<SiteCalendarSyncResult> {
        const outcomes: SubscriptionSyncOutcome[] = [];
        for (const subscription of subscriptions) {
            const result = fetched.get(subscription.id)!;
            const subscriptionStatus: CalendarSyncStatus = result.kind === 'failed' ? result.status : status;
            await deps.repo.recordFetch(subscription.id, { status: subscriptionStatus, fetchedAt });
            outcomes.push({ subscriptionId: subscription.id, status: subscriptionStatus });
        }
        await pruneCachedFinished();
        return { status, subscriptions: outcomes };
    }
}
