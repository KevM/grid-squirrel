import { activeFeeds, withLockedCalendars } from './calendar-transaction';
import type { CalendarColor, CalendarSubscription, TripForecast, IgnoredLocation } from '../contracts/calendar';
import { mappedHomeGuard } from '@/lib/home-membership-access';
import { type VehiclePruneCar } from '../domain/finished-drives';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import { decryptSecret, encryptSecret } from '@/lib/token-crypto';
import { calendarUrlContext } from './calendar-secret-backfill';
import { locationHash } from './calendar-trips';
import { normalizeCalendarUrl } from './ics-fetch';
import type { LatLng } from '../contracts/map';
import { drivingWallKwh, resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';
import { type SiteForecastBasis, readCalendarRevision, readForecastBasis } from './forecast-basis';
import { type RawTripRow, TRIP_COLUMNS, mapTrip } from './forecast-trips';
import { needsPruning, pruneFinishedTrips, pruneAndDeductInTx } from './prune-trips';
import { type CalendarFetchRecord, writeFetchRecord, type SubscriptionForecast, replaceSiteTripForecasts } from './replace-forecasts';

export type { SiteForecastBasis } from './forecast-basis';
export type { CalendarFetchRecord } from './replace-forecasts';

// Storage for calendar subscriptions, the short-lived trip forecast and the ignore list.
// The .ics URL is a bearer secret: it is encrypted with its row id as AAD and only
// `listSubscriptionsForSync` ever decrypts it. Nothing here stores Apple Maps data.

export const MAXIMUM_CALENDAR_LABEL_LENGTH = 80;
export const MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH = 60;
export const DEFAULT_MAX_ROUND_TRIP_MILES = 300;
export const MAXIMUM_ROUND_TRIP_MILES = 2000;

export class EvCalendarValidationError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'EvCalendarValidationError';
    }
}


export interface CalendarSubscriptionForSync extends CalendarSubscription {
    url: string;
    etag: string | null;
    lastModified: string | null;
    createdByEmail: string | null;
}

export interface CreateCalendarSubscriptionInput {
    url: string;
    label: string;
    taggedOnly?: boolean;
    maxRoundTripMiles?: number;
    createdByUserId: string;
}

export interface UpdateCalendarSubscriptionInput {
    color?: CalendarColor;
    label?: string;
    taggedOnly?: boolean;
    maxRoundTripMiles?: number;
}

export interface SiteCalendarContext {
    timeZone: string;
    /** From the site's solar setup; null until the owner sets a location. */
    home: LatLng | null;
    /** Site members' email addresses (lowercased), for declined-event filtering. */
    memberEmails: string[];
}

interface RawSubscriptionRow {
    color: CalendarColor;
    matched_tags: string[] | null;
    id: string;
    site_id: string;
    label: string;
    url_host: string;
    encrypted_url: string;
    tagged_only: boolean;
    max_round_trip_miles: number | string;
    etag: string | null;
    last_modified: string | null;
    last_fetched_at: Date | null;
    last_parsed_at: Date | null;
    last_status: string | null;
    created_at: Date;
    updated_at: Date;
    created_by_email?: string | null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);

type SubscriptionSummary = Omit<RawSubscriptionRow, 'encrypted_url' | 'etag' | 'last_modified'>;

function mapSubscription(row: SubscriptionSummary): CalendarSubscription {
    return {
        id: row.id,
        siteId: row.site_id,
        label: row.label,
        color: row.color,
        matchedTags: row.matched_tags,
        urlHost: row.url_host,
        taggedOnly: row.tagged_only,
        maxRoundTripMiles: Number(row.max_round_trip_miles),
        lastFetchedAt: iso(row.last_fetched_at),
        lastParsedAt: iso(row.last_parsed_at),
        lastStatus: row.last_status,
        createdAt: row.created_at.toISOString(),
        updatedAt: row.updated_at.toISOString(),
    };
}

function validateLabel(value: unknown, max: number, what: string): string {
    if (typeof value !== 'string') throw new EvCalendarValidationError(`Enter a ${what}.`);
    const label = value.trim();
    if (label.length === 0 || label.length > max) {
        throw new EvCalendarValidationError(`${what[0].toUpperCase()}${what.slice(1)} must be 1 to ${max} characters.`);
    }
    return label;
}

function validateMaxRoundTrip(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAXIMUM_ROUND_TRIP_MILES) {
        throw new EvCalendarValidationError(`Driving limit must be between 1 and ${MAXIMUM_ROUND_TRIP_MILES} miles.`);
    }
    return value;
}

const SUBSCRIPTION_COLUMNS = `id, site_id, label, color, matched_tags, url_host, encrypted_url, tagged_only, max_round_trip_miles,
    etag, last_modified, last_fetched_at, last_parsed_at, last_status, created_at, updated_at`;

export class EvCalendarRepo {
    constructor(private readonly db: Pool = defaultPool, private readonly clock = () => new Date(), private readonly memberId?: string) {}

    /** Validates and stores a new subscription; throws CalendarUrlError for an unusable link. */
    async createSubscription(siteId: string, input: CreateCalendarSubscriptionInput): Promise<CalendarSubscription> {
        if (!this.memberId || this.memberId !== input.createdByUserId) {
            throw new EvCalendarValidationError('Sign in to connect your calendar.');
        }
        const url = normalizeCalendarUrl(input.url);
        const label = validateLabel(input.label, MAXIMUM_CALENDAR_LABEL_LENGTH, 'calendar name');
        const maxRoundTripMiles = validateMaxRoundTrip(input.maxRoundTripMiles ?? DEFAULT_MAX_ROUND_TRIP_MILES);
        const id = randomUUID();
        const res = await this.db.query<RawSubscriptionRow>(
            `INSERT INTO "SiteCalendarSubscription"
               (id, site_id, created_by_user_id, label, encrypted_url, url_host, tagged_only, max_round_trip_miles)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             RETURNING ${SUBSCRIPTION_COLUMNS}`,
            [id, siteId, input.createdByUserId, label, encryptSecret(url.href, calendarUrlContext(id)), url.hostname,
                input.taggedOnly ?? false, maxRoundTripMiles],
        );
        return mapSubscription(res.rows[0]);
    }

    /** A hidden feed contributes demand, but only the viewer's rows may leave PostgreSQL. */
    async forecastSubscriptions(siteId: string, memberId?: string) {
        const result = await this.db.query<SubscriptionSummary | { id: null }>(
            `WITH active AS (${activeFeeds()})
             SELECT s.id, s.site_id, s.label, s.color, s.matched_tags, s.url_host, s.tagged_only,
                    s.max_round_trip_miles, s.last_fetched_at, s.last_parsed_at, s.last_status, s.created_at, s.updated_at
             FROM (SELECT 1 FROM active LIMIT 1) household
             LEFT JOIN "SiteCalendarSubscription" s
               ON s.site_id = $1 AND s.created_by_user_id = $2 AND s.id IN (SELECT id FROM active)
             ORDER BY s.created_at, s.id`,
            [siteId, memberId || null],
        );
        // No active feeds produce zero rows. A household with no visible feeds produces one null row.
        return { hasCalendars: result.rows.length > 0, visible: result.rows.flatMap(row => row.id === null ? [] : [mapSubscription(row)]) };
    }

    async listSubscriptions(siteId: string): Promise<CalendarSubscription[]> {
        const res = await this.db.query<RawSubscriptionRow>(
            `SELECT ${SUBSCRIPTION_COLUMNS} FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id IN (${activeFeeds()}) AND ($2::text IS NULL OR created_by_user_id = $2) ORDER BY created_at, id`,
            [siteId, this.memberId ?? null],
        );
        return res.rows.map(mapSubscription);
    }

    /** Shared car edits invalidate every owner’s plan without opening any private feed. */
    async invalidateCarForecasts(siteId: string, now: Date): Promise<void> {
        await this.withSiteEditLock(siteId, async client => {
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

    async hasSubscriptions(siteId: string): Promise<boolean> {
        const res = await this.db.query<{ exists: boolean }>(
            `SELECT EXISTS (${activeFeeds()}) AS exists`,
            [siteId],
        );
        return Boolean(res.rows[0]?.exists);
    }

    /**
     * The site's subscriptions with decrypted URLs and validators: the only read that decrypts,
     * for the server-side sync and never for a response. Throws if a row's ciphertext was tampered with.
     */
    async listSubscriptionsForSync(siteId: string): Promise<CalendarSubscriptionForSync[]> {
        const res = await this.db.query<RawSubscriptionRow>(
            `SELECT s.id, s.site_id, s.label, s.color, s.matched_tags, s.url_host, s.encrypted_url, s.tagged_only, s.max_round_trip_miles,
                    s.etag, s.last_modified, s.last_fetched_at, s.last_parsed_at, s.last_status, s.created_at, s.updated_at,
                    NULLIF(LOWER(TRIM(COALESCE(u.email, u.tesla_email))), '') AS created_by_email
             FROM "SiteCalendarSubscription" s
             LEFT JOIN "User" u ON u.id = s.created_by_user_id
             WHERE s.site_id = $1 AND s.id IN (${activeFeeds()}) AND ($2::text IS NULL OR s.created_by_user_id = $2) ORDER BY s.created_at, s.id`,
            [siteId, this.memberId ?? null],
        );
        return res.rows.map(row => ({
            ...mapSubscription(row),
            url: decryptSecret(row.encrypted_url, calendarUrlContext(row.id)),
            etag: row.etag,
            lastModified: row.last_modified,
            createdByEmail: row.created_by_email ?? null,
        }));
    }

    async updateSubscription(
        siteId: string,
        subscriptionId: string,
        patch: UpdateCalendarSubscriptionInput,
    ): Promise<CalendarSubscription | null> {
        const label = patch.label === undefined ? null : validateLabel(patch.label, MAXIMUM_CALENDAR_LABEL_LENGTH, 'calendar name');
        const maxRoundTripMiles = patch.maxRoundTripMiles === undefined ? null : validateMaxRoundTrip(patch.maxRoundTripMiles);
        // Settings change the plan (tags, driving limit), so the edit replans the site.
        return this.withSiteEditLock(siteId, async client => {
            const res = await client.query<RawSubscriptionRow>(
                `UPDATE "SiteCalendarSubscription"
                 SET label = COALESCE($3, label),
                     color = COALESCE($6, color),
                     tagged_only = COALESCE($4, tagged_only),
                     max_round_trip_miles = COALESCE($5, max_round_trip_miles),
                     updated_at = clock_timestamp()
                 WHERE site_id = $1 AND id = $2 AND created_by_user_id = $7
                 RETURNING ${SUBSCRIPTION_COLUMNS}`,
                [siteId, subscriptionId, label, patch.taggedOnly ?? null, maxRoundTripMiles, patch.color ?? null, this.memberId],
            );
            return res.rows[0] ? mapSubscription(res.rows[0]) : null;
        });
    }

    /**
     * Deleting a subscription removes its trip forecast (FK cascade). The other calendars' trips
     * may have been chained through its stops, so the site is replanned on the next sync.
     */
    async deleteSubscription(
        siteId: string,
        subscriptionId: string,
        pruning?: { now: Date; cars: readonly VehiclePruneCar[] },
    ): Promise<boolean> {
        return this.withSiteEditLock(siteId, async (client, earliestCreated) => {
            const existsRes = await client.query(
                'SELECT 1 FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3',
                [siteId, subscriptionId, this.memberId],
            );
            if ((existsRes.rowCount ?? 0) === 0) return false;

            if (pruning) {
                await pruneAndDeductInTx(client, siteId, pruning.now, pruning.cars, earliestCreated, []);
            }
            const res = await client.query(
                'DELETE FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3',
                [siteId, subscriptionId, this.memberId],
            );
            return (res.rowCount ?? 0) > 0;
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
            'SELECT subscription_id, event_uid_hash, vehicle_job_id FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2 AND end_at > $3 AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)',
            [siteId, tripId, this.clock(), this.memberId],
        );
        const key = trip.rows[0];
        if (!key) return false;
        return this.withSiteEditLock(siteId, async client => {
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
            'SELECT location_hash FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2 AND end_at > $3 AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)',
            [siteId, tripId, this.clock(), this.memberId],
        );
        if (!res.rows[0]) return null;
        return this.insertIgnored(siteId, res.rows[0].location_hash, label);
    }

    private async insertIgnored(siteId: string, hash: string, rawLabel: string): Promise<IgnoredLocation> {
        const label = validateLabel(rawLabel, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, 'place name');
        const res = await this.withSiteEditLock(siteId, client => client.query<{ id: string | number; label: string; created_at: Date }>(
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
        const res = await this.withSiteEditLock(siteId, client =>
            client.query('DELETE FROM "SiteIgnoredLocation" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3', [siteId, id, this.memberId]));
        return (res.rowCount ?? 0) > 0;
    }

    /**
     * Runs a change that affects the site's plan (an exclusion, ignored place, or calendar setting or
     * deletion) holding the site's calendar rows, so it serializes with `replaceSiteTripForecasts`.
     * It clears only the editor's validators, so the next sync re-reads their calendars
     * and re-chains the site instead of keeping trips routed around the old plan.
     */
    private async withSiteEditLock<T>(
        siteId: string,
        edit: (client: PoolClient, earliestCreated: Date | null) => Promise<T>,
    ): Promise<T> {
        return withLockedCalendars(this.db, siteId, 'all', async (client, _feeds, earliestCreated) => {
            const value = await edit(client, earliestCreated);
            await client.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL WHERE site_id = $1 AND created_by_user_id = $2', [siteId, this.memberId]);
            return { value };
        });
    }
}
