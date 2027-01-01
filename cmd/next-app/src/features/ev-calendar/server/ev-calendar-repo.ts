import { activeFeeds, withSiteEditLock } from './calendar-transaction';
import type { TripForecast, IgnoredLocation } from '../contracts/calendar';
import { mappedHomeGuard } from '@/lib/home-membership-access';
import { type VehiclePruneCar } from '../domain/finished-drives';
import { CalendarSubscriptions, type CreateCalendarSubscriptionInput, type UpdateCalendarSubscriptionInput } from './calendar-subscriptions';
import { validateLabel, EvCalendarValidationError, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH } from './calendar-validation';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import { locationHash } from './calendar-trips';
import type { LatLng } from '../contracts/map';
import { drivingWallKwh, resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import { type SiteForecastBasis, readCalendarRevision, readForecastBasis } from './forecast-basis';
import { type RawTripRow, TRIP_COLUMNS, mapTrip } from './forecast-trips';
import { needsPruning, pruneFinishedTrips } from './prune-trips';
import { type CalendarFetchRecord, writeFetchRecord, type SubscriptionForecast, replaceSiteTripForecasts } from './replace-forecasts';

export type { SiteForecastBasis } from './forecast-basis';
export type { CalendarFetchRecord } from './replace-forecasts';

export {
    DEFAULT_MAX_ROUND_TRIP_MILES, MAXIMUM_ROUND_TRIP_MILES, MAXIMUM_CALENDAR_LABEL_LENGTH,
    MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, EvCalendarValidationError,
} from './calendar-validation';
export type { CalendarSubscriptionForSync, CreateCalendarSubscriptionInput, UpdateCalendarSubscriptionInput } from './calendar-subscriptions';

export interface SiteCalendarContext {
    timeZone: string;
    /** From the site's solar setup; null until the owner sets a location. */
    home: LatLng | null;
    /** Site members' email addresses (lowercased), for declined-event filtering. */
    memberEmails: string[];
}

const OWNED_TRIP = `FROM "SiteCalendarTripForecast"
    WHERE site_id = $1 AND id = $2 AND end_at > $3
      AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)`;

export class EvCalendarRepo {
    private readonly subscriptions: CalendarSubscriptions;

    constructor(private readonly db: Pool = defaultPool, private readonly clock = () => new Date(), private readonly memberId?: string) {
        this.subscriptions = new CalendarSubscriptions(db, memberId);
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
        await withSiteEditLock(this.db, this.memberId, siteId, async client => {
            // Bump the basis to reject plans already in flight, and force a full owner refresh.
            await client.query(`UPDATE "SiteCalendarSubscription"
                SET last_parsed_at = NULL, last_status = 'pending', updated_at = clock_timestamp() WHERE site_id = $1`, [siteId]);
            // Excluded routes must be replanned on restore. Active routes remain usable
            // until each owner refreshes, including for deduction and return timing.
            await client.query(`UPDATE "SiteCalendarTripForecast"
                SET distance_miles = NULL, estimated_wall_kwh = NULL, return_wall_kwh = NULL, skip_reason = NULL
                WHERE site_id = $1 AND end_at > $2 AND excluded`, [siteId, now]);
            const cars = await client.query<{ id: string; car_settings: Parameters<typeof resolveCarDrivingSettings>[0] }>(
                `SELECT id, car_settings FROM "SiteLoadProfile" WHERE site_id = $1 AND kind = 'car' AND car_settings IS NOT NULL`,
                [siteId],
            );
            for (const car of cars.rows) {
                const perMile = drivingWallKwh(1, resolveCarDrivingSettings(car.car_settings));
                if (!Number.isFinite(perMile)) continue;
                // Only total distance is cached. Preserve the prior return leg's share.
                await client.query(`UPDATE "SiteCalendarTripForecast"
                    SET estimated_wall_kwh = round((distance_miles * $4::float8)::numeric, 2),
                        return_wall_kwh = CASE WHEN estimated_wall_kwh > 0
                            THEN round((distance_miles * $4::float8 * return_wall_kwh / estimated_wall_kwh)::numeric, 2)
                            ELSE return_wall_kwh END
                    WHERE site_id = $1 AND end_at > $2 AND vehicle_job_id = $3
                      AND NOT excluded AND skip_reason IS NULL AND distance_miles IS NOT NULL`,
                [siteId, now, car.id, perMile]);
            }
        });
    }

    async recordFetch(subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
        await writeFetchRecord(this.db, subscriptionId, record);
    }

    /** Where the forecast starts each car's day, the zone its days are counted in, and member emails. */
    async getSiteContext(
        siteId: string,
        options: { includeMemberEmails?: boolean } = {},
    ): Promise<SiteCalendarContext | null> {
        const includeMemberEmails = options.includeMemberEmails ?? true;
        const [res, emailsRes] = await Promise.all([
            this.db.query<{ timezone: string; latitude: number | string | null; longitude: number | string | null }>(
                `SELECT s.timezone, l.latitude, l.longitude
                 FROM "Site" s LEFT JOIN "SiteSolarLayout" l ON l.site_id = s.id
                 WHERE s.id = $1`,
                [siteId],
            ),
            includeMemberEmails
                ? this.db.query<{ email: string }>(
                    `SELECT DISTINCT LOWER(TRIM(COALESCE(u.email, u.tesla_email))) AS email
                     FROM "User" u
                     WHERE NULLIF(TRIM(COALESCE(u.email, u.tesla_email)), '') IS NOT NULL
                       AND EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = $1
                           AND m.user_id = u.id AND m.access_suspended_at IS NULL ${mappedHomeGuard('m')})
                     ORDER BY email`,
                    [siteId],
                )
                : Promise.resolve({ rows: [] as { email: string }[] }),
        ]);
        const row = res.rows[0];
        if (!row) return null;
        const home = row.latitude !== null && row.longitude !== null
            ? { latitude: Number(row.latitude), longitude: Number(row.longitude) }
            : null;
        return {
            timeZone: row.timezone,
            home,
            memberEmails: emailsRes.rows.map(r => r.email),
        };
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

    /** A read-only preview cannot fold completed trips into the saved charge anchor. */
    async hasPendingDriving(siteId: string, now: Date): Promise<boolean> {
        const result = await this.db.query(
            `SELECT 1 FROM "SiteCalendarTripForecast"
             WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()})
             AND NOT excluded AND skip_reason IS NULL AND (estimated_wall_kwh IS NOT NULL OR distance_miles IS NOT NULL)
             LIMIT 1`,
            [siteId, now],
        );
        return result.rows.length > 0;
    }

    /** Include returns not yet reconciled as well as those whose appointment has been removed. */
    async vehicleUnavailability(siteId: string, now: Date): Promise<Map<string, Date>> {
        const result = await this.db.query<{ job_id: string; available_at: Date }>(
            `SELECT job_id, max(available_at) AS available_at FROM (
                SELECT vehicle_job_id AS job_id, available_at FROM "SiteCalendarReturn"
                WHERE site_id = $1 AND available_at > $2 AND subscription_id IN (${activeFeeds()})
                UNION ALL
                SELECT vehicle_job_id, return_at FROM "SiteCalendarTripForecast"
                WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()}) AND return_at > $2 AND NOT home_changed AND distance_miles IS NOT NULL AND NOT excluded AND skip_reason IS NULL
            ) AS returns GROUP BY job_id`,
            [siteId, now],
        );
        return new Map(result.rows.map(row => [row.job_id, row.available_at]));
    }

    /** Trips across every subscription on the site, from `fromDate` (site-local) on. */
    async listTripForecasts(siteId: string, fromDate?: string, now = this.clock()): Promise<TripForecast[]> {
        const res = await this.db.query<RawTripRow>(
            `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
             WHERE site_id = $1 AND subscription_id IN (${activeFeeds()}) AND ($4::text IS NULL OR subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)) AND end_at > $3 AND (excluded OR skip_reason IS NOT NULL OR distance_miles IS NOT NULL) AND ($2::date IS NULL OR trip_date >= $2::date)
             ORDER BY start_at, vehicle_job_id`,
            [siteId, fromDate ?? null, now, this.memberId ?? null],
        );
        return res.rows.map(mapTrip);
    }

    // Resolve the owned row before waiting for a sync. The stable key survives row replacement.
    async updateTrip(
        siteId: string,
        tripId: number,
        patch: { excluded?: boolean; chainOverride?: boolean | null },
    ): Promise<boolean> {
        if (patch.excluded === undefined && patch.chainOverride === undefined) return false;
        const trip = await this.db.query<{ subscription_id: string; event_uid_hash: string; vehicle_job_id: string }>(
            `SELECT subscription_id, event_uid_hash, vehicle_job_id ${OWNED_TRIP}`,
            [siteId, tripId, this.clock(), this.memberId],
        );
        const key = trip.rows[0];
        if (!key) return false;
        return withSiteEditLock(this.db, this.memberId, siteId, async client => {
            const res = await client.query(
                `UPDATE "SiteCalendarTripForecast"
                 SET excluded = COALESCE($5::boolean, excluded),
                     distance_miles = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE distance_miles END,
                     estimated_wall_kwh = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE estimated_wall_kwh END,
                     return_wall_kwh = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE return_wall_kwh END,
                     chain_override = CASE WHEN $6::boolean THEN $7::boolean ELSE chain_override END,
                     chained_from_previous = COALESCE($7, chained_from_previous),
                     updated_at = now()
                 WHERE site_id = $1 AND subscription_id = $2 AND event_uid_hash = $3 AND vehicle_job_id = $4`,
                [siteId, key.subscription_id, key.event_uid_hash, key.vehicle_job_id,
                    patch.excluded ?? null, patch.chainOverride !== undefined, patch.chainOverride ?? null],
            );
            return (res.rowCount ?? 0) > 0;
        });
    }

    /** Ignores a place by raw LOCATION text (hashed here; the text is not stored). */
    async addIgnoredLocation(siteId: string, location: string, label: string): Promise<IgnoredLocation> {
        if (!location.trim()) throw new EvCalendarValidationError('Enter a location to ignore.');
        return this.insertIgnored(siteId, locationHash(siteId, location), label);
    }

    /** Ignores the place a forecast trip goes to; null when the trip is gone. */
    async ignoreTripLocation(siteId: string, tripId: number, label: string): Promise<IgnoredLocation | null> {
        const res = await this.db.query<{ location_hash: string }>(
            `SELECT location_hash ${OWNED_TRIP}`,
            [siteId, tripId, this.clock(), this.memberId],
        );
        if (!res.rows[0]) return null;
        return this.insertIgnored(siteId, res.rows[0].location_hash, label);
    }

    private async insertIgnored(siteId: string, hash: string, rawLabel: string): Promise<IgnoredLocation> {
        const label = validateLabel(rawLabel, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, 'place name');
        const res = await withSiteEditLock(this.db, this.memberId, siteId, client => client.query<{ id: string | number; label: string; created_at: Date }>(
            `INSERT INTO "SiteIgnoredLocation" (site_id, normalized_location_hash, label, created_by_user_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (site_id, created_by_user_id, normalized_location_hash) DO UPDATE SET label = EXCLUDED.label
             RETURNING id, label, created_at`,
            [siteId, hash, label, this.memberId],
        ));
        const row = res.rows[0];
        return { id: Number(row.id), label: row.label, createdAt: row.created_at.toISOString() };
    }

    async listIgnoredLocations(siteId: string): Promise<IgnoredLocation[]> {
        const res = await this.db.query<{ id: string | number; label: string; created_at: Date }>(
            'SELECT id, label, created_at FROM "SiteIgnoredLocation" WHERE site_id = $1 AND created_by_user_id = $2 ORDER BY label, id',
            [siteId, this.memberId],
        );
        return res.rows.map(row => ({ id: Number(row.id), label: row.label, createdAt: row.created_at.toISOString() }));
    }

    async removeIgnoredLocation(siteId: string, id: number): Promise<boolean> {
        const res = await withSiteEditLock(this.db, this.memberId, siteId, client =>
            client.query('DELETE FROM "SiteIgnoredLocation" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3', [siteId, id, this.memberId]));
        return (res.rowCount ?? 0) > 0;
    }
}
