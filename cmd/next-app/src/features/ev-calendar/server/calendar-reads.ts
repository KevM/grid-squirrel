import type { Pool } from 'pg';
import type { TripForecast } from '../contracts/calendar';
import { activeFeeds } from './calendar-transaction';
import { mappedHomeGuard } from '@/lib/home-membership-access';
import type { LatLng } from '../contracts/map';
import { type RawTripRow, TRIP_COLUMNS, mapTrip } from './forecast-trips';

export interface SiteCalendarContext {
    timeZone: string;
    /** From the site's solar setup; null until the owner sets a location. */
    home: LatLng | null;
    /** Site members' email addresses (lowercased), for declined-event filtering. */
    memberEmails: string[];
}

/** Where the forecast starts each car's day, the zone its days are counted in, and member emails. */
export async function getSiteContext(
    db: Pool,
    siteId: string,
    options: { includeMemberEmails?: boolean } = {},
): Promise<SiteCalendarContext | null> {
    const includeMemberEmails = options.includeMemberEmails ?? true;
    const [res, emailsRes] = await Promise.all([
        db.query<{ timezone: string; latitude: number | string | null; longitude: number | string | null }>(
            `SELECT s.timezone, l.latitude, l.longitude
             FROM "Site" s LEFT JOIN "SiteSolarLayout" l ON l.site_id = s.id
             WHERE s.id = $1`,
            [siteId],
        ),
        includeMemberEmails
            ? db.query<{ email: string }>(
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

/** A read-only preview cannot fold completed trips into the saved charge anchor. */
export async function hasPendingDriving(db: Pool, siteId: string, now: Date): Promise<boolean> {
    const result = await db.query(
        `SELECT 1 FROM "SiteCalendarTripForecast"
         WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()})
         AND NOT excluded AND skip_reason IS NULL AND (estimated_wall_kwh IS NOT NULL OR distance_miles IS NOT NULL)
         LIMIT 1`,
        [siteId, now],
    );
    return result.rows.length > 0;
}

/** Include returns not yet reconciled as well as those whose appointment has been removed. */
export async function vehicleUnavailability(db: Pool, siteId: string, now: Date): Promise<Map<string, Date>> {
    const result = await db.query<{ job_id: string; available_at: Date }>(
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
export async function listTripForecasts(db: Pool, memberId: string | undefined, siteId: string, now: Date, fromDate?: string): Promise<TripForecast[]> {
    const res = await db.query<RawTripRow>(
        `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
         WHERE site_id = $1 AND subscription_id IN (${activeFeeds()}) AND ($4::text IS NULL OR subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)) AND end_at > $3 AND (excluded OR skip_reason IS NOT NULL OR distance_miles IS NOT NULL) AND ($2::date IS NULL OR trip_date >= $2::date)
         ORDER BY start_at, vehicle_job_id`,
        [siteId, fromDate ?? null, now, memberId ?? null],
    );
    return res.rows.map(mapTrip);
}
