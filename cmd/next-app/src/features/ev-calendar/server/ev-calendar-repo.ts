import { CalendarEdits, type TripPatch } from './calendar-edits';
import { invalidateCarForecasts } from './car-forecast-invalidation';
import * as reads from './calendar-reads';
export type { SiteCalendarContext } from './calendar-reads';
import type { TripForecast } from '../contracts/calendar';
import { type VehiclePruneCar } from '../domain/finished-drives';
import { CalendarSubscriptions, type CreateCalendarSubscriptionInput, type UpdateCalendarSubscriptionInput } from './calendar-subscriptions';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import { type SiteForecastBasis, readCalendarRevision, readForecastBasis } from './forecast-basis';
import { needsPruning, pruneFinishedTrips } from './prune-trips';
import { type CalendarFetchRecord, writeFetchRecord, type SubscriptionForecast, replaceSiteTripForecasts } from './replace-forecasts';

export type { SiteForecastBasis } from './forecast-basis';
export type { CalendarFetchRecord } from './replace-forecasts';

export {
    DEFAULT_MAX_ROUND_TRIP_MILES, MAXIMUM_ROUND_TRIP_MILES, MAXIMUM_CALENDAR_LABEL_LENGTH,
    MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, EvCalendarValidationError,
} from './calendar-validation';
export type { CalendarSubscriptionForSync, CreateCalendarSubscriptionInput, UpdateCalendarSubscriptionInput } from './calendar-subscriptions';

export class EvCalendarRepo {
    private readonly subscriptions: CalendarSubscriptions;
    private readonly edits: CalendarEdits;

    constructor(private readonly db: Pool = defaultPool, private readonly clock = () => new Date(), private readonly memberId?: string) {
        this.subscriptions = new CalendarSubscriptions(db, memberId);
        this.edits = new CalendarEdits(db, clock, memberId);
    }

    createSubscription(siteId: string, input: CreateCalendarSubscriptionInput) {
        return this.subscriptions.createSubscription(siteId, input);
    }

    forecastSubscriptions(siteId: string, memberId?: string) {
        return this.subscriptions.forecastSubscriptions(siteId, memberId);
    }

    listSubscriptions(siteId: string) {
        return this.subscriptions.listSubscriptions(siteId);
    }

    hasSubscriptions(siteId: string) {
        return this.subscriptions.hasSubscriptions(siteId);
    }

    listSubscriptionsForSync(siteId: string) {
        return this.subscriptions.listSubscriptionsForSync(siteId);
    }

    updateSubscription(siteId: string, subscriptionId: string, patch: UpdateCalendarSubscriptionInput) {
        return this.subscriptions.updateSubscription(siteId, subscriptionId, patch);
    }

    deleteSubscription(siteId: string, subscriptionId: string, pruning?: { now: Date; cars: readonly VehiclePruneCar[] }) {
        return this.subscriptions.deleteSubscription(siteId, subscriptionId, pruning);
    }

    /** Shared car edits invalidate every owner’s plan without opening any private feed. */
    async invalidateCarForecasts(siteId: string, now: Date): Promise<void> {
        await invalidateCarForecasts(this.db, siteId, now);
    }

    async recordFetch(subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
        await writeFetchRecord(this.db, subscriptionId, record);
    }

    getSiteContext(siteId: string, options?: { includeMemberEmails?: boolean }) {
        return reads.getSiteContext(this.db, siteId, options);
    }

    calendarRevision(siteId: string): Promise<string> {
        return readCalendarRevision(this.db, siteId, this.memberId);
    }

    /**
     * What a plan depends on besides the calendars: the trips the user excluded and the places they
     * ignored. Pass it back to `replaceSiteTripForecasts`, which refuses to store a stale plan.
     */
    async forecastBasis(siteId: string): Promise<SiteForecastBasis> {
        return readForecastBasis(this.db, siteId, this.memberId);
    }

    async replaceSiteTripForecasts(
        siteId: string,
        basis: SiteForecastBasis,
        forecasts: readonly SubscriptionForecast[],
        pruning?: { now: Date; cars: readonly VehiclePruneCar[] },
    ): Promise<Map<string, TripForecast[]> | null> {
        return replaceSiteTripForecasts(this.db, this.memberId, siteId, basis, forecasts, pruning);
    }

    async pruneFinishedTrips(
        siteId: string,
        now: Date,
        cars: readonly VehiclePruneCar[] | ((client: PoolClient) => Promise<readonly VehiclePruneCar[]>),
        mode: 'forecast' | 'locked' = 'locked',
    ): Promise<number> {
        // Mutations and retention must always serialize with calendar replacement.
        if (mode === 'forecast' && typeof cars !== 'function' && !await needsPruning(this.db, siteId, now, cars)) return 0;
        return pruneFinishedTrips(this.db, siteId, now, cars);
    }

    hasPendingDriving(siteId: string, now: Date) {
        return reads.hasPendingDriving(this.db, siteId, now);
    }

    vehicleUnavailability(siteId: string, now: Date) {
        return reads.vehicleUnavailability(this.db, siteId, now);
    }

    listTripForecasts(siteId: string, fromDate?: string, now = this.clock()) {
        return reads.listTripForecasts(this.db, this.memberId, siteId, now, fromDate);
    }

    updateTrip(siteId: string, tripId: number, patch: TripPatch) {
        return this.edits.updateTrip(siteId, tripId, patch);
    }

    addIgnoredLocation(siteId: string, location: string, label: string) {
        return this.edits.addIgnoredLocation(siteId, location, label);
    }

    ignoreTripLocation(siteId: string, tripId: number, label: string) {
        return this.edits.ignoreTripLocation(siteId, tripId, label);
    }

    listIgnoredLocations(siteId: string) {
        return this.edits.listIgnoredLocations(siteId);
    }

    removeIgnoredLocation(siteId: string, id: number) {
        return this.edits.removeIgnoredLocation(siteId, id);
    }
}
