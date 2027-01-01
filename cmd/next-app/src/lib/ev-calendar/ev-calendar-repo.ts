import { mappedHomeGuard } from '../home-membership-access';
import { CROSSOVER_MI_PER_KWH } from './efficiency-units';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '../db';
import { decryptSecret, encryptSecret } from '../token-crypto';
import { calendarUrlContext } from './calendar-secret-backfill';
import { locationHash } from './calendar-trips';
import { normalizeCalendarUrl } from './ics-fetch';
import { tripKey, type LatLng, type PlannedTrip, type TripSkipReason } from './trip-chainer';
import { drivingWallKwh, resolveCarDrivingSettings, type ResolvedCarDrivingSettings } from '@/features/smart-shift/domain/jobs';
import {
    insertVehicleSocSnapshot,
    type VehicleSocSnapshot,
    type VehicleSocSource,
    type VehicleSocConfidence,
} from './vehicle-soc-repo';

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


const calendarColors = ['gray', 'pink', 'brown', 'gold'] as const;
type CalendarColor = typeof calendarColors[number];

export function isCalendarColor(value: unknown): value is CalendarColor {
    return calendarColors.some(color => color === value);
}

export interface CalendarSubscription {
    color?: CalendarColor;
    matchedTags?: string[] | null;
    id: string;
    siteId: string;
    label: string;
    /** Host only, for display; the full URL is never returned. */
    urlHost: string;
    taggedOnly: boolean;
    maxRoundTripMiles: number;
    lastFetchedAt: string | null;
    lastParsedAt: string | null;
    lastStatus: string | null;
    createdAt: string;
    updatedAt: string;
}

export interface CalendarSubscriptionForSync extends CalendarSubscription {
    url: string;
    etag: string | null;
    lastModified: string | null;
    createdByEmail: string | null;
}

export interface VehiclePruneCar {
    jobId: string;
    capacityKwh: number;
    initialStateOfCharge: number;
    driving: ResolvedCarDrivingSettings;
    /** Car creation/update ISO timestamp, bounding baseline drift so new cars don't inherit older subscription age. */
    createdAt?: string | null;
}

export interface FinishedTripForDeduction {
    eventUidHash: string;
    vehicleJobId: string;
    startAt?: Date;
    endAt: Date;
    estimatedWallKwh: number | null;
    /** Return-leg wall kWh (0 for non-final chained stops); when present, replaces the 50% mid-trip fallback. */
    returnWallKwh?: number | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface FinishedDriveDeduction {
    vehicleJobId: string;
    socPct: number;
    /** Pre-clamp SoC trajectory (may be < 0) so unconfirmed charging reconciles against full driving deductions. */
    unclampedSocPct: number;
    recordedAt: Date;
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

export interface TripForecast {
    /** The home changed after this route was planned. */
    homeChanged?: boolean;
    id: number;
    subscriptionId: string;
    vehicleJobId: string;
    eventUidHash: string;
    /** Site-local `YYYY-MM-DD`. */
    date: string;
    startAt: string;
    endAt: string;
    /** Travel-adjusted time the car leaves home (falls back to `startAt` when absent). */
    departAt?: string | null;
    /** Travel-adjusted time the car returns home (falls back to `endAt` when absent). */
    returnAt?: string | null;
    displayTitle: string;
    distanceMiles: number | null;
    estimatedWallKwh: number | null;
    returnWallKwh?: number | null;
    chainedFromPrevious: boolean;
    chainOverride?: boolean | null;
    excluded: boolean;
    skipReason: TripSkipReason | null;
}

export interface IgnoredLocation {
    id: number;
    label: string;
    createdAt: string;
}

export interface SiteCalendarContext {
    timeZone: string;
    /** From the site's solar setup; null until the owner sets a location. */
    home: LatLng | null;
    /** Site members' email addresses (lowercased), for declined-event filtering. */
    memberEmails: string[];
}

export interface CalendarFetchRecord {
    matchedTags?: string[];
    status: string;
    fetchedAt: Date;
    /** Set when the body was parsed; leave undefined on 304 or failure. */
    parsedAt?: Date;
    /** Undefined keeps the stored validators. */
    etag?: string | null;
    lastModified?: string | null;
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

interface RawTripRow {
    home_changed: boolean;
    driving_settings?: Parameters<typeof resolveCarDrivingSettings>[0] | null;
    id: string | number;
    subscription_id: string;
    vehicle_job_id: string;
    event_uid_hash: string;
    trip_date: string;
    start_at: Date;
    end_at: Date;
    depart_at: Date | null;
    return_at: Date | null;
    display_title: string;
    distance_miles: number | string | null;
    estimated_wall_kwh: number | string | null;
    return_wall_kwh?: number | string | null;
    chained_from_previous: boolean;
    chain_override?: boolean | null;
    excluded: boolean;
    skip_reason: TripSkipReason | null;
}

const iso = (value: Date | null) => (value ? value.toISOString() : null);
const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

function mapSubscription(row: RawSubscriptionRow): CalendarSubscription {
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

function mapTrip(row: RawTripRow): TripForecast {
    // Older routed trips may predate energy estimates. Never expose car settings on a trip.
    const miles = numberOrNull(row.distance_miles);
    const energy = numberOrNull(row.estimated_wall_kwh) ?? (
        miles !== null && !row.excluded && !row.skip_reason && row.driving_settings
            ? roundTwo(drivingWallKwh(miles, resolveCarDrivingSettings(row.driving_settings)))
            : null
    );
    return {
        id: Number(row.id),
        subscriptionId: row.subscription_id,
        vehicleJobId: row.vehicle_job_id,
        eventUidHash: row.event_uid_hash,
        date: row.trip_date,
        startAt: row.start_at.toISOString(),
        endAt: row.end_at.toISOString(),
        departAt: iso(row.depart_at),
        returnAt: iso(row.return_at),
        displayTitle: row.display_title,
        distanceMiles: miles,
        estimatedWallKwh: energy,
        returnWallKwh: row.return_wall_kwh === undefined ? null : numberOrNull(row.return_wall_kwh),
        chainedFromPrevious: row.chained_from_previous,
        chainOverride: row.chain_override ?? null,
        excluded: row.excluded,
        skipReason: row.skip_reason,
        ...(row.home_changed ? { homeChanged: true } : {}),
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
const TRIP_COLUMNS = `id, home_changed, subscription_id, vehicle_job_id, event_uid_hash, to_char(trip_date, 'YYYY-MM-DD') AS trip_date,
    start_at, end_at, depart_at, return_at, display_title, distance_miles, estimated_wall_kwh, return_wall_kwh, chained_from_previous, chain_override, excluded, skip_reason,
    CASE WHEN estimated_wall_kwh IS NULL THEN (
        SELECT j.car_settings FROM "SiteLoadProfile" j
        WHERE j.site_id = "SiteCalendarTripForecast".site_id AND j.id = vehicle_job_id AND j.kind = 'car'
    ) END AS driving_settings`;
const MS_PER_DAY = 86_400_000;
const roundTwo = (value: number) => Math.round(value * 100) / 100;

// A completed event reappears in later feed windows, possibly reassigned to a
// different car. Only a previously stored trip can be charged. Deleting that
// row in the snapshot transaction consumes it without retaining an event ID.
export function mergeFinishedTripsForDeduction(
    cached: readonly FinishedTripForDeduction[],
    planned: readonly FinishedTripForDeduction[],
): FinishedTripForDeduction[] {
    const updates = new Map(planned.map(trip => [tripKey(trip), trip]));
    return cached.map(trip => updates.get(tripKey(trip)) ?? trip);
}

/**
 * Pure helper computing SoC deductions for finished trips and prorated `dailyBaselineMiles`
 * since each car's latest snapshot (or earliest calendar subscription if no snapshot exists yet).
 */
export function computeFinishedDriveDeductions(params: {
    cars: readonly VehiclePruneCar[];
    latestSnapshots: ReadonlyMap<string, VehicleSocSnapshot>;
    /** Latest non-drift (`source !== 'estimated_drift'`) snapshots so mid-trip corrections survive intervening drift syncs. */
    latestConfirmedAnchors?: ReadonlyMap<string, VehicleSocSnapshot>;
    finishedTrips: readonly FinishedTripForDeduction[];
    earliestSubscriptionCreatedAt: Date | null;
    now: Date;
}): FinishedDriveDeduction[] {
    const nowMs = params.now.getTime();
    const deductions: FinishedDriveDeduction[] = [];

    for (const car of params.cars) {
        const latest = params.latestSnapshots.get(car.jobId) ?? null;
        const subCreatedMs = params.earliestSubscriptionCreatedAt?.getTime() ?? nowMs;
        const carCreatedMs = car.createdAt ? Date.parse(car.createdAt) : Number.NaN;
        const fallbackAnchorMs = Number.isFinite(carCreatedMs)
            ? Math.max(subCreatedMs, carCreatedMs)
            : subCreatedMs;
        const anchorMs = latest
            ? Date.parse(latest.recordedAt)
            : fallbackAnchorMs;
        if (!Number.isFinite(anchorMs)) continue;

        const baseSoc = latest ? (latest.unclampedSocPct ?? latest.socPct) : car.initialStateOfCharge;
        const seenEvents = new Set<string>();
        let tripBatteryKwh = 0;
        let countedTrips = 0;
        let hadExcludedFinishedTrip = false;

        for (const trip of params.finishedTrips) {
            if (trip.vehicleJobId !== car.jobId) continue;
            if (seenEvents.has(trip.eventUidHash)) continue;
            seenEvents.add(trip.eventUidHash);
            const endMs = trip.endAt.getTime();
            if (endMs <= anchorMs || endMs > nowMs) continue;
            if (trip.excluded) {
                hadExcludedFinishedTrip = true;
                continue;
            }
            if (trip.skipReason !== null || trip.estimatedWallKwh === null || trip.estimatedWallKwh <= 0) {
                continue;
            }
            // If a manual/measured anchor was recorded while the event was already underway (after startAt),
            // the outbound leg is already reflected in that anchor; deduct only the remaining return leg.
            // Exclude `estimated_drift` and `detected_charge`, neither of which accounts for unfinished trips.
            const isDirectMeasurement = (source: VehicleSocSource) =>
                source !== 'estimated_drift' && source !== 'detected_charge';
            const confirmedCandidate = params.latestConfirmedAnchors?.get(car.jobId) ?? latest;
            const confirmed = confirmedCandidate && isDirectMeasurement(confirmedCandidate.source)
                ? confirmedCandidate
                : null;
            const confirmedMs = confirmed ? Date.parse(confirmed.recordedAt) : Number.NaN;
            const isMidTripCorrection =
                Number.isFinite(confirmedMs)
                && trip.startAt !== undefined
                && confirmedMs > trip.startAt.getTime()
                && confirmedMs <= endMs;
            const remainingWallKwh = isMidTripCorrection
                ? (trip.returnWallKwh !== undefined && trip.returnWallKwh !== null
                    ? Math.min(trip.estimatedWallKwh, Math.max(0, trip.returnWallKwh))
                    : trip.estimatedWallKwh * 0.5)
                : trip.estimatedWallKwh;
            tripBatteryKwh += remainingWallKwh * car.driving.chargingEfficiency;
            countedTrips += 1;
        }

        const elapsedDays = Math.max(0, (nowMs - anchorMs) / MS_PER_DAY);
        const canDriftBaseline =
            car.driving.dailyBaselineMiles > 0
            && elapsedDays > 0;
        const baselineBatteryKwh = canDriftBaseline
            ? (car.driving.dailyBaselineMiles * elapsedDays) / (car.driving.efficiencyMiPerKwh ?? CROSSOVER_MI_PER_KWH)
            : 0;

        const totalBatteryKwh = tripBatteryKwh + baselineBatteryKwh;
        const dropPct = car.capacityKwh > 0 ? (totalBatteryKwh / car.capacityKwh) * 100 : 0;
        if (countedTrips === 0 && !hadExcludedFinishedTrip && dropPct < 0.5) continue;

        const rawSocPct = roundTwo(baseSoc - dropPct);
        deductions.push({
            vehicleJobId: car.jobId,
            socPct: Math.max(0, Math.min(100, rawSocPct)),
            unclampedSocPct: rawSocPct,
            recordedAt: params.now,
        });
    }

    return deductions;
}

export interface SiteForecastBasis {
    /** `${eventUidHash}:${vehicleJobId}` of every trip the user excluded on the site. */
    excludedKeys: ReadonlySet<string>;
    /** `${eventUidHash}:${vehicleJobId}` -> true (force chain) or false (force separate). */
    chainOverrides?: ReadonlyMap<string, boolean>;
    ignoredLocationHashes: ReadonlySet<string>;
    ignoredBySubscription?: Map<string, Set<string>>;
    /** The site's calendars and their settings revision (`id:updated_at`, sorted). */
    calendars: string;
}

type Queryable = Pick<Pool, 'query'> | PoolClient;

// Suspension keeps the feed and its normal expiry clock. Use the same membership
// test for fetching, the in-flight revision check, planning and completed drives.
const activeFeeds = () => `SELECT feed.id FROM "SiteCalendarSubscription" feed
    JOIN "SiteMember" owner ON owner.site_id = feed.site_id AND owner.user_id = feed.created_by_user_id
    WHERE feed.site_id = $1 AND owner.access_suspended_at IS NULL ${mappedHomeGuard('owner')}`;

async function readForecastBasis(db: Queryable, siteId: string, memberId?: string): Promise<SiteForecastBasis> {
    // Sequential on purpose: lockForecastBasis passes a transaction client.
    const tripFlags = await db.query<{ event_uid_hash: string; vehicle_job_id: string; excluded: boolean; chain_override: boolean | null }>(
        `SELECT event_uid_hash, vehicle_job_id, excluded, chain_override
         FROM "SiteCalendarTripForecast"
         WHERE site_id = $1 AND ($2::text IS NULL OR subscription_id IN (
             SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $2
         )) AND (excluded OR chain_override IS NOT NULL)`,
        [siteId, memberId ?? null],
    );
    const ignored = await db.query<{ id: string; normalized_location_hash: string }>(
        `SELECT s.id, i.normalized_location_hash FROM "SiteIgnoredLocation" i
         JOIN "SiteCalendarSubscription" s USING (site_id, created_by_user_id) WHERE i.site_id = $1 AND ($2::text IS NULL OR s.created_by_user_id = $2)`,
        [siteId, memberId ?? null],
    );
    const ignoredBySubscription = new Map<string, Set<string>>();
    for (const row of ignored.rows) {
        const places = ignoredBySubscription.get(row.id) ?? new Set<string>();
        places.add(row.normalized_location_hash);
        ignoredBySubscription.set(row.id, places);
    }
    const calendars = await db.query<{ revision: string }>(
        `SELECT id || ':' || to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS revision
         FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id IN (${activeFeeds()}) AND ($2::text IS NULL OR created_by_user_id = $2) ORDER BY id`,
        [siteId, memberId ?? null],
    );
    const excludedKeys = new Set<string>();
    const chainOverrides = new Map<string, boolean>();
    for (const r of tripFlags.rows) {
        const key = `${r.event_uid_hash}:${r.vehicle_job_id}`;
        if (r.excluded) excludedKeys.add(key);
        if (r.chain_override !== null) chainOverrides.set(key, r.chain_override);
    }
    return {
        excludedKeys,
        chainOverrides,
        ignoredBySubscription,
        ignoredLocationHashes: new Set(ignored.rows.map(r => r.id + ":" + r.normalized_location_hash)),
        calendars: calendars.rows.map(r => r.revision).join(','),
    };
}

/** Records one fetch. `parsedAt` and validators are only written when given (304s keep them). */
async function writeFetchRecord(db: Queryable, subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
    await db.query(
        `UPDATE "SiteCalendarSubscription"
         SET last_status = $2,
             matched_tags = COALESCE($9, matched_tags),
             last_fetched_at = $3,
             last_parsed_at = COALESCE($4, last_parsed_at),
             etag = CASE WHEN $5 THEN $6 ELSE etag END,
             last_modified = CASE WHEN $7 THEN $8 ELSE last_modified END
         WHERE id = $1`,
        [
            subscriptionId, record.status, record.fetchedAt, record.parsedAt ?? null,
            record.etag !== undefined, record.etag ?? null,
            record.lastModified !== undefined, record.lastModified ?? null, record.matchedTags ?? null,
        ],
    );
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(value => b.has(value));
const sameBoolMap = (a?: ReadonlyMap<string, boolean>, b?: ReadonlyMap<string, boolean>) => {
    const left = a ?? new Map<string, boolean>();
    const right = b ?? new Map<string, boolean>();
    return left.size === right.size && [...left.entries()].every(([k, v]) => right.get(k) === v);
};

/** Inserts planned trips; trips for a non-car or deleted job are dropped rather than failing the batch. */
async function insertTrips(client: PoolClient, siteId: string, subscriptionId: string, trips: readonly PlannedTrip[]): Promise<void> {
    if (trips.length === 0) return;
    const json = trips.map(trip => ({
        vehicle_job_id: trip.vehicleJobId,
        event_uid_hash: trip.eventUidHash,
        trip_date: trip.localDate,
        start_at: trip.start.toInstant().toString(),
        end_at: trip.end.toInstant().toString(),
        depart_at: trip.departAt.toInstant().toString(),
        return_at: trip.returnAt.toInstant().toString(),
        display_title: trip.displayTitle,
        location_hash: trip.locationHash,
        distance_miles: trip.distanceMiles,
        estimated_wall_kwh: trip.estimatedWallKwh,
        return_wall_kwh: trip.returnWallKwh,
        chained_from_previous: trip.chainedFromPrevious,
        chain_override: trip.chainOverride ?? null,
        excluded: trip.excluded,
        skip_reason: trip.skipReason,
    }));
    await client.query(
        `INSERT INTO "SiteCalendarTripForecast" (
           site_id, subscription_id, vehicle_job_id, event_uid_hash, trip_date, start_at, end_at,
           depart_at, return_at, display_title, location_hash, distance_miles, estimated_wall_kwh,
           return_wall_kwh, chained_from_previous, chain_override, excluded, skip_reason)
         SELECT $1, $2, t.vehicle_job_id, t.event_uid_hash, t.trip_date, t.start_at, t.end_at,
           t.depart_at, t.return_at, t.display_title, t.location_hash, t.distance_miles,
           t.estimated_wall_kwh, t.return_wall_kwh, t.chained_from_previous, t.chain_override, t.excluded, t.skip_reason
         FROM jsonb_to_recordset($3::jsonb) AS t(
           vehicle_job_id text, event_uid_hash text, trip_date date, start_at timestamptz,
           end_at timestamptz, depart_at timestamptz, return_at timestamptz, display_title text,
           location_hash text, distance_miles double precision, estimated_wall_kwh double precision,
           return_wall_kwh double precision, chained_from_previous boolean, chain_override boolean, excluded boolean,
           skip_reason text)
         WHERE EXISTS (
           SELECT 1 FROM "SiteLoadProfile" p
           WHERE p.site_id = $1 AND p.id = t.vehicle_job_id AND p.kind = 'car')
         ON CONFLICT (site_id, event_uid_hash, vehicle_job_id) DO NOTHING`,
        [siteId, subscriptionId, JSON.stringify(json)],
    );
}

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
        return this.withSiteEditLock(siteId, async client => {
            const existsRes = await client.query(
                'SELECT 1 FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3',
                [siteId, subscriptionId, this.memberId],
            );
            if ((existsRes.rowCount ?? 0) === 0) return false;

            if (pruning) {
                const subRes = await client.query<{ created_at: Date | null }>(
                    'SELECT MIN(created_at) AS created_at FROM "SiteCalendarSubscription" WHERE site_id = $1',
                    [siteId],
                );
                const earliestCreated = subRes.rows[0]?.created_at ?? null;
                await this.pruneAndDeductInTx(client, siteId, pruning.now, pruning.cars, earliestCreated, []);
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

    /**
     * What a plan depends on besides the calendars: the trips the user excluded and the places they
     * ignored. Pass it back to `replaceSiteTripForecasts`, which refuses to store a stale plan.
     */
    async forecastBasis(siteId: string): Promise<SiteForecastBasis> {
        return readForecastBasis(this.db, siteId, this.memberId);
    }

    /**
     * Replaces the forecasts of the given calendars in one transaction, if `basis` is still current;
     * otherwise stores nothing and returns null, so the caller re-plans. When `pruning` is given,
     * finished trips (`end_at <= now`) are folded into `VehicleSocSnapshot` and deleted/omitted in
     * the same transaction so `SiteCalendarTripForecast` holds only the rolling 10-day forecast.
     */
    async replaceSiteTripForecasts(
        siteId: string,
        basis: SiteForecastBasis,
        forecasts: ReadonlyArray<{ subscriptionId: string; trips: readonly PlannedTrip[] | null; fetch?: CalendarFetchRecord }>,
        pruning?: { now: Date; cars: readonly VehiclePruneCar[] },
    ): Promise<Map<string, TripForecast[]> | null> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            // Plan edits hold these rows too (withSiteEditLock), so the basis read below cannot
            // change before commit.
            const owned = await client.query<{ id: string; created_at: Date }>(
                `SELECT id, created_at FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id IN (${activeFeeds()}) ORDER BY id FOR UPDATE`,
                [siteId],
            );
            const ownedIds = new Set(owned.rows.map(row => row.id));
            const current = await readForecastBasis(client, siteId, this.memberId);
            if (
                current.calendars !== basis.calendars
                || !sameSet(current.excludedKeys, basis.excludedKeys)
                || !sameBoolMap(current.chainOverrides, basis.chainOverrides)
                || !sameSet(current.ignoredLocationHashes, basis.ignoredLocationHashes)
            ) {
                await client.query('ROLLBACK');
                return null;
            }

            if (pruning) {
                const plannedFinished: FinishedTripForDeduction[] = [];
                for (const forecast of forecasts) {
                    if (!ownedIds.has(forecast.subscriptionId) || !forecast.trips) continue;
                    for (const trip of forecast.trips) {
                        if (trip.end.epochMilliseconds <= pruning.now.getTime()) {
                            plannedFinished.push({
                                eventUidHash: trip.eventUidHash,
                                vehicleJobId: trip.vehicleJobId,
                                startAt: new Date(trip.start.epochMilliseconds),
                                endAt: new Date(trip.end.epochMilliseconds),
                                estimatedWallKwh: trip.estimatedWallKwh,
                                returnWallKwh: trip.returnWallKwh,
                                excluded: trip.excluded,
                                skipReason: trip.skipReason,
                            });
                        }
                    }
                }
                const earliestCreated = owned.rows.reduce<Date | null>(
                    (min, row) => (!min || row.created_at < min ? row.created_at : min),
                    null,
                );
                await this.pruneAndDeductInTx(client, siteId, pruning.now, pruning.cars, earliestCreated, plannedFinished);
            }

            // After pruning, an event spanning a prior deduction may be an extension
            // of an already consumed trip. Only carry it forward if it was still live
            // in this subscription. Never keep a ledger of completed appointments.
            const driftAt = new Map<string, number>();
            const stillLive = new Map<string, Set<string>>();
            if (pruning && forecasts.some(f => f.trips?.some(t =>
                t.start.epochMilliseconds < pruning.now.getTime() && t.end.epochMilliseconds > pruning.now.getTime()))) {
                const estimates = await client.query<{ vehicle_job_id: string; recorded_at: Date }>(
                    `SELECT vehicle_job_id, max(recorded_at) AS recorded_at FROM "VehicleSocSnapshot"
                     WHERE site_id = $1 AND source = 'estimated_drift' GROUP BY vehicle_job_id`, [siteId],
                );
                for (const row of estimates.rows) driftAt.set(row.vehicle_job_id, row.recorded_at.getTime());
                const live = await client.query<{ subscription_id: string; vehicle_job_id: string; event_uid_hash: string }>(
                    `SELECT subscription_id, vehicle_job_id, event_uid_hash FROM "SiteCalendarTripForecast"
                     WHERE site_id = $1 AND end_at > $2`, [siteId, pruning.now],
                );
                for (const row of live.rows) {
                    const keys = stillLive.get(row.subscription_id) ?? new Set<string>();
                    keys.add(tripKey({ vehicleJobId: row.vehicle_job_id, eventUidHash: row.event_uid_hash }));
                    stillLive.set(row.subscription_id, keys);
                }
            }

            const stored = new Map<string, TripForecast[]>();
            for (const { subscriptionId, trips, fetch } of forecasts) {
                if (!ownedIds.has(subscriptionId)) continue;
                // In the same transaction, so an edit committed after this cannot be overwritten by
                // a stale "parsed today" (which would let 304s keep an outdated plan).
                if (fetch) await writeFetchRecord(client, subscriptionId, fetch);
                if (trips === null) {
                    await client.query(
                        'DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1 AND NOT excluded',
                        [subscriptionId],
                    );
                } else {
                    const activeTrips = pruning
                        ? trips.filter(trip => trip.end.epochMilliseconds > pruning.now.getTime()
                            && (trip.start.epochMilliseconds >= (driftAt.get(trip.vehicleJobId) ?? -Infinity)
                                || stillLive.get(subscriptionId)?.has(tripKey(trip))))
                        : trips;
                    await client.query('DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1', [subscriptionId]);
                    await insertTrips(client, siteId, subscriptionId, activeTrips);
                }
                const res = await client.query<RawTripRow>(
                    `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
                     WHERE subscription_id = $1 ORDER BY start_at, vehicle_job_id`,
                    [subscriptionId],
                );
                stored.set(subscriptionId, res.rows.map(mapTrip));
            }
            await client.query('COMMIT');
            return stored;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * Folds any finished trips (`end_at <= now`) and prorated daily baseline drift into
     * `VehicleSocSnapshot`, then deletes finished rows in one transaction (used on 304 Not Modified).
     */
    async pruneFinishedTrips(
        siteId: string,
        now: Date,
        cars: readonly VehiclePruneCar[] | ((client: PoolClient) => Promise<readonly VehiclePruneCar[]>),
    ): Promise<number> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            const owned = await client.query<{ created_at: Date }>(
                'SELECT created_at FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY id FOR UPDATE',
                [siteId],
            );
            const earliestCreated = owned.rows.reduce<Date | null>(
                (min, row) => (!min || row.created_at < min ? row.created_at : min),
                null,
            );
            // The scheduled reader resolves jobs under the same locks as replacement.
            const pruneCars = typeof cars === 'function' ? await cars(client) : cars;
            const deleted = await this.pruneAndDeductInTx(client, siteId, now, pruneCars, earliestCreated, []);
            if (deleted > 0) {
                // Reject a sync whose cutoff predates this deletion, even for trips
                // without exclusions or chain overrides. Keep fetch validators intact.
                await client.query(
                    'UPDATE "SiteCalendarSubscription" SET updated_at = clock_timestamp() WHERE site_id = $1',
                    [siteId],
                );
            }
            await client.query('COMMIT');
            return deleted;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }

    private async pruneAndDeductInTx(
        client: PoolClient,
        siteId: string,
        now: Date,
        cars: readonly VehiclePruneCar[],
        earliestSubscriptionCreatedAt: Date | null,
        plannedFinished: readonly FinishedTripForDeduction[],
    ): Promise<number> {
        const finishedRes = await client.query<{
            event_uid_hash: string;
            vehicle_job_id: string;
            start_at: Date;
            end_at: Date;
            distance_miles: number | string | null;
            estimated_wall_kwh: number | string | null;
            return_wall_kwh: number | string | null;
            excluded: boolean;
            skip_reason: TripSkipReason | null;
        }>(
            `SELECT event_uid_hash, vehicle_job_id,
                    start_at,
                    end_at,
                    -- Keep the event key so a newly routed leg can replace it during this sync.
                    CASE WHEN NOT home_changed THEN distance_miles END AS distance_miles,
                    CASE WHEN NOT home_changed THEN estimated_wall_kwh END AS estimated_wall_kwh,
                    CASE WHEN NOT home_changed THEN return_wall_kwh END AS return_wall_kwh,
                    excluded, skip_reason
             FROM "SiteCalendarTripForecast"
             WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()}) AND (estimated_wall_kwh IS NOT NULL OR distance_miles IS NOT NULL)`,
            [siteId, now],
        );

        // The feed identifies whose access to check after the stop itself is gone.
        // The existing retention schedule wakes at the earliest outstanding return.
        await client.query(
            `WITH saved AS (
                INSERT INTO "SiteCalendarReturn" AS r (site_id, vehicle_job_id, subscription_id, available_at)
                SELECT site_id, vehicle_job_id, subscription_id, max(return_at)
                FROM "SiteCalendarTripForecast"
                WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()}) AND return_at > $2 AND NOT home_changed AND distance_miles IS NOT NULL AND NOT excluded AND skip_reason IS NULL
                GROUP BY site_id, vehicle_job_id, subscription_id
                ON CONFLICT (site_id, vehicle_job_id, subscription_id) DO UPDATE
                SET available_at = GREATEST(r.available_at, excluded.available_at)
                RETURNING vehicle_job_id, available_at
            )
            UPDATE "SiteLoadProfile" p
            SET vehicle_unavailable_until = LEAST(p.vehicle_unavailable_until, saved.next_expiry)
            FROM (SELECT vehicle_job_id, min(available_at) AS next_expiry FROM saved GROUP BY vehicle_job_id) saved
            WHERE p.site_id = $1 AND p.id = saved.vehicle_job_id`,
            [siteId, now],
        );

        const deletedRes = await client.query(
            'DELETE FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND end_at <= $2',
            [siteId, now],
        );

        // Clear identifiers left by older versions, including on unsubscribe.
        await client.query('DELETE FROM "SiteProcessedCalendarTrip" WHERE site_id = $1', [siteId]);

        if (cars.length > 0) {
            const snapRes = await client.query<{
                id: string | number;
                vehicle_job_id: string;
                soc_pct: number | string;
                unclamped_soc_pct: number | string | null;
                source: VehicleSocSource;
                confidence: VehicleSocConfidence;
                recorded_at: Date;
            }>(
                `SELECT DISTINCT ON (vehicle_job_id) id, vehicle_job_id, soc_pct, unclamped_soc_pct, source, confidence, recorded_at
                 FROM "VehicleSocSnapshot"
                 WHERE site_id = $1
                 ORDER BY vehicle_job_id, recorded_at DESC, id DESC`,
                [siteId],
            );
            const latestSnapshots = new Map<string, VehicleSocSnapshot>(
                snapRes.rows.map(row => [
                    row.vehicle_job_id,
                    {
                        id: Number(row.id),
                        vehicleJobId: row.vehicle_job_id,
                        socPct: Number(row.soc_pct),
                        unclampedSocPct: numberOrNull(row.unclamped_soc_pct),
                        source: row.source,
                        confidence: row.confidence,
                        recordedAt: row.recorded_at.toISOString(),
                    },
                ]),
            );

            const confirmedSnapRes = await client.query<{
                id: string | number;
                vehicle_job_id: string;
                soc_pct: number | string;
                source: VehicleSocSource;
                confidence: VehicleSocConfidence;
                recorded_at: Date;
            }>(
                `SELECT DISTINCT ON (vehicle_job_id) id, vehicle_job_id, soc_pct, source, confidence, recorded_at
                 FROM "VehicleSocSnapshot"
                 WHERE site_id = $1 AND source NOT IN ('estimated_drift', 'detected_charge')
                 ORDER BY vehicle_job_id, recorded_at DESC, id DESC`,
                [siteId],
            );
            const latestConfirmedAnchors = new Map<string, VehicleSocSnapshot>(
                confirmedSnapRes.rows.map(row => [
                    row.vehicle_job_id,
                    {
                        id: Number(row.id),
                        vehicleJobId: row.vehicle_job_id,
                        socPct: Number(row.soc_pct),
                        source: row.source,
                        confidence: row.confidence,
                        recordedAt: row.recorded_at.toISOString(),
                    },
                ]),
            );

            const drivingByJob = new Map(cars.map(car => [car.jobId, car.driving]));
            const cachedFinished: FinishedTripForDeduction[] = finishedRes.rows.map(row => ({
                eventUidHash: row.event_uid_hash,
                vehicleJobId: row.vehicle_job_id,
                startAt: row.start_at,
                endAt: row.end_at,
                estimatedWallKwh: numberOrNull(row.estimated_wall_kwh) ?? (
                    row.distance_miles != null && drivingByJob.has(row.vehicle_job_id)
                        ? roundTwo(drivingWallKwh(Number(row.distance_miles), drivingByJob.get(row.vehicle_job_id)!))
                        : null
                ),
                returnWallKwh: numberOrNull(row.return_wall_kwh),
                excluded: row.excluded,
                skipReason: row.skip_reason,
            }));
            const finishedTrips = mergeFinishedTripsForDeduction(cachedFinished, plannedFinished);

            const deductions = computeFinishedDriveDeductions({
                cars,
                latestSnapshots,
                latestConfirmedAnchors,
                finishedTrips,
                earliestSubscriptionCreatedAt,
                now,
            });
            for (const deduction of deductions) {
                await insertVehicleSocSnapshot(client, siteId, deduction.vehicleJobId, {
                    socPct: deduction.socPct,
                    unclampedSocPct: deduction.unclampedSocPct,
                    source: 'estimated_drift',
                    confidence: 'estimated',
                    recordedAt: deduction.recordedAt,
                });
            }
        }

        return deletedRes.rowCount ?? 0;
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

    /**
     * Excludes or restores a trip. Applied by (event, car), so it still lands when a sync replaced the
     * row (and its id) after the caller read it; returns false when the trip is gone.
     */
    async setTripExcluded(siteId: string, tripId: number, excluded: boolean): Promise<boolean> {
        const trip = await this.db.query<{ subscription_id: string; event_uid_hash: string; vehicle_job_id: string }>(
            'SELECT subscription_id, event_uid_hash, vehicle_job_id FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2 AND end_at > $3 AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)',
            [siteId, tripId, this.clock(), this.memberId],
        );
        const key = trip.rows[0];
        if (!key) return false;
        return this.withSiteEditLock(siteId, async client => {
            const res = await client.query(
                `UPDATE "SiteCalendarTripForecast" SET excluded = $5, updated_at = now(),
                    distance_miles = CASE WHEN excluded AND NOT $5 THEN NULL ELSE distance_miles END,
                    estimated_wall_kwh = CASE WHEN excluded AND NOT $5 THEN NULL ELSE estimated_wall_kwh END,
                    return_wall_kwh = CASE WHEN excluded AND NOT $5 THEN NULL ELSE return_wall_kwh END
                 WHERE site_id = $1 AND subscription_id = $2 AND event_uid_hash = $3 AND vehicle_job_id = $4`,
                [siteId, key.subscription_id, key.event_uid_hash, key.vehicle_job_id, excluded],
            );
            return (res.rowCount ?? 0) > 0;
        });
    }

    /**
     * Forces a trip to chain from the previous same-day stop (`true`), separate (`false`),
     * or return to automatic chaining (`null`). Applied by (event, car) so it survives re-syncs.
     */
    async setTripChainOverride(siteId: string, tripId: number, chainOverride: boolean | null): Promise<boolean> {
        const trip = await this.db.query<{ subscription_id: string; event_uid_hash: string; vehicle_job_id: string }>(
            'SELECT subscription_id, event_uid_hash, vehicle_job_id FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND id = $2 AND end_at > $3 AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)',
            [siteId, tripId, this.clock(), this.memberId],
        );
        const key = trip.rows[0];
        if (!key) return false;
        return this.withSiteEditLock(siteId, async client => {
            const res = await client.query(
                `UPDATE "SiteCalendarTripForecast"
                 SET chain_override = $5,
                     chained_from_previous = COALESCE($5, chained_from_previous),
                     updated_at = now()
                 WHERE site_id = $1 AND subscription_id = $2 AND event_uid_hash = $3 AND vehicle_job_id = $4`,
                [siteId, key.subscription_id, key.event_uid_hash, key.vehicle_job_id, chainOverride],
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
    private async withSiteEditLock<T>(siteId: string, edit: (client: PoolClient) => Promise<T>): Promise<T> {
        const client = await this.db.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT 1 FROM "SiteCalendarSubscription" WHERE site_id = $1 ORDER BY id FOR UPDATE', [siteId]);
            const result = await edit(client);
            await client.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL WHERE site_id = $1 AND created_by_user_id = $2', [siteId, this.memberId]);
            await client.query('COMMIT');
            return result;
        } catch (error) {
            await client.query('ROLLBACK').catch(() => undefined);
            throw error;
        } finally {
            client.release();
        }
    }
}
