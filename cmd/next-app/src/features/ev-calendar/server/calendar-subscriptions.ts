import type { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import type { CalendarColor, CalendarSubscription } from '../contracts/calendar';
import type { VehiclePruneCar } from '../domain/finished-drives';
import { activeFeeds, withSiteEditLock } from './calendar-transaction';
import { pruneAndDeductInTx } from './prune-trips';
import {
    DEFAULT_MAX_ROUND_TRIP_MILES, MAXIMUM_ROUND_TRIP_MILES, MAXIMUM_CALENDAR_LABEL_LENGTH,
    EvCalendarValidationError, validateLabel,
} from './calendar-validation';
import { decryptSecret, encryptSecret } from '@/lib/token-crypto';
import { calendarUrlContext } from './calendar-secret-backfill';
import { normalizeCalendarUrl } from './ics-fetch';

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

function validateMaxRoundTrip(value: unknown): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > MAXIMUM_ROUND_TRIP_MILES) {
        throw new EvCalendarValidationError(`Driving limit must be between 1 and ${MAXIMUM_ROUND_TRIP_MILES} miles.`);
    }
    return value;
}

// Only the sync projection includes the encrypted URL and HTTP validators.
const SUMMARY_FIELDS = [
    'id', 'site_id', 'label', 'color', 'matched_tags', 'url_host', 'tagged_only', 'max_round_trip_miles',
    'last_fetched_at', 'last_parsed_at', 'last_status', 'created_at', 'updated_at',
] as const satisfies readonly (keyof SubscriptionSummary)[];
const SUBSCRIPTION_COLUMNS = SUMMARY_FIELDS.join(', ');
const JOINED_COLUMNS = SUMMARY_FIELDS.map(field => `s.${field}`).join(', ');

export class CalendarSubscriptions {
    constructor(private readonly db: Pool, private readonly memberId?: string) {}

    /** Validates and stores a new subscription; throws CalendarUrlError for an unusable link. */
    async createSubscription(siteId: string, input: CreateCalendarSubscriptionInput): Promise<CalendarSubscription> {
        if (!this.memberId || this.memberId !== input.createdByUserId) {
            throw new EvCalendarValidationError('Sign in to connect your calendar.');
        }
        const url = normalizeCalendarUrl(input.url);
        const label = validateLabel(input.label, MAXIMUM_CALENDAR_LABEL_LENGTH, 'calendar name');
        const maxRoundTripMiles = validateMaxRoundTrip(input.maxRoundTripMiles ?? DEFAULT_MAX_ROUND_TRIP_MILES);
        const id = randomUUID();
        const res = await this.db.query<SubscriptionSummary>(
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
             SELECT ${JOINED_COLUMNS}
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
        const res = await this.db.query<SubscriptionSummary>(
            `SELECT ${SUBSCRIPTION_COLUMNS} FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id IN (${activeFeeds()}) AND ($2::text IS NULL OR created_by_user_id = $2) ORDER BY created_at, id`,
            [siteId, this.memberId ?? null],
        );
        return res.rows.map(mapSubscription);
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
            `SELECT ${JOINED_COLUMNS}, s.encrypted_url, s.etag, s.last_modified,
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
        return withSiteEditLock(this.db, this.memberId, siteId, async client => {
            const res = await client.query<SubscriptionSummary>(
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
        return withSiteEditLock(this.db, this.memberId, siteId, async (client, earliestCreated) => {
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
}
