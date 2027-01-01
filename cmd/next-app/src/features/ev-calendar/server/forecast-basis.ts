import { activeFeeds } from './calendar-transaction';
import type { Pool, PoolClient } from 'pg';
import { tripKey } from '../domain/trip-key';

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

export async function readCalendarRevision(db: Queryable, siteId: string, memberId?: string): Promise<string> {
    const calendars = await db.query<{ revision: string }>(
        `SELECT id || ':' || to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US') AS revision
         FROM "SiteCalendarSubscription" WHERE site_id = $1 AND id IN (${activeFeeds()}) AND ($2::text IS NULL OR created_by_user_id = $2) ORDER BY id`,
        [siteId, memberId ?? null],
    );
    return calendars.rows.map(r => r.revision).join(',');
}

export async function readForecastBasis(db: Queryable, siteId: string, memberId?: string): Promise<SiteForecastBasis> {
    // Sequential on purpose: withLockedCalendars passes a transaction client.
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
    const calendars = await readCalendarRevision(db, siteId, memberId);
    const excludedKeys = new Set<string>();
    const chainOverrides = new Map<string, boolean>();
    for (const r of tripFlags.rows) {
        const key = tripKey({ eventUidHash: r.event_uid_hash, vehicleJobId: r.vehicle_job_id });
        if (r.excluded) excludedKeys.add(key);
        if (r.chain_override !== null) chainOverrides.set(key, r.chain_override);
    }
    return {
        excludedKeys,
        chainOverrides,
        ignoredBySubscription,
        ignoredLocationHashes: new Set(ignored.rows.map(r => r.id + ":" + r.normalized_location_hash)),
        calendars,
    };
}

const sameSet = (a: ReadonlySet<string>, b: ReadonlySet<string>) => a.size === b.size && [...a].every(value => b.has(value));
const sameBoolMap = (a?: ReadonlyMap<string, boolean>, b?: ReadonlyMap<string, boolean>) => {
    const left = a ?? new Map<string, boolean>();
    const right = b ?? new Map<string, boolean>();
    return left.size === right.size && [...left.entries()].every(([k, v]) => right.get(k) === v);
};

export function matchesForecastBasis(current: SiteForecastBasis, planned: SiteForecastBasis): boolean {
    return current.calendars === planned.calendars
        && sameSet(current.excludedKeys, planned.excludedKeys)
        && sameBoolMap(current.chainOverrides, planned.chainOverrides)
        && sameSet(current.ignoredLocationHashes, planned.ignoredLocationHashes);
}
