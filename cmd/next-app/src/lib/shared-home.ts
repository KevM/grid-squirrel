import { readableMembersSql } from './home-membership-access';
import { DEFAULT_CHARGING_EFFICIENCY, drivingWallKwh } from '@/features/load-planning/domain/driving-settings';
import { pool } from './db';
import { memberLabel, type MemberIdentity } from './member-identity';

export async function sharedHome(siteId: string, memberId: string) {
    const params = [siteId, memberId];
    const [members, integrations, trips] = await Promise.all([
        pool.query<MemberIdentity>(`
            SELECT u.display_name AS name, COALESCE(u.email, u.tesla_email) AS email
            FROM ${readableMembersSql()} m JOIN "User" u ON m.user_id = u.id AND u.is_active
            WHERE m.site_id = $1 AND m.user_id <> $2 AND m.access_suspended_at IS NULL ORDER BY m.joined_at, u.id`, params),
        sharedIntegrations(siteId, memberId),
        pool.query<{
            departure: Date; vehicle: string; energy: number | null;
            miles: number; driving: number | null; charging: number | null;
        }>(`
            SELECT t.depart_at AS departure, j.name AS vehicle, t.estimated_wall_kwh AS energy,
                   t.distance_miles AS miles,
                   (j.car_settings->>'efficiencyMiPerKwh')::float8 AS driving,
                   (j.car_settings->>'chargingEfficiency')::float8 AS charging
            FROM "SiteCalendarTripForecast" t
            JOIN "SiteCalendarSubscription" s ON s.site_id = t.site_id AND s.id = t.subscription_id
            JOIN ${readableMembersSql()} m ON m.site_id = s.site_id AND m.user_id = s.created_by_user_id
            JOIN "User" u ON u.id = m.user_id AND u.is_active
            JOIN "SiteLoadProfile" j ON j.site_id = t.site_id AND j.id = t.vehicle_job_id
            WHERE m.access_suspended_at IS NULL AND t.site_id = $1 AND s.created_by_user_id <> $2 AND t.end_at > now()
              AND t.depart_at > now() AND t.distance_miles IS NOT NULL AND NOT t.excluded AND t.skip_reason IS NULL
            ORDER BY t.depart_at`, params),
    ]);
    return {
        members: members.rows.map(memberLabel),
        integrations,
        trips: trips.rows.map(row => ({
            departure: row.departure.toISOString(),
            vehicle: row.vehicle,
            energy: row.energy === null ? Math.round(drivingWallKwh(Number(row.miles), {
                efficiencyMiPerKwh: row.driving,
                chargingEfficiency: row.charging ?? DEFAULT_CHARGING_EFFICIENCY,
            }) * 100) / 100 : Number(row.energy),
        })),
    };
}

export async function sharedIntegrations(siteId: string, memberId: string) {
    const result = await pool.query<{ label: string }>(`
            WITH active_members AS (
                SELECT m.user_id, u.session_version FROM ${readableMembersSql()} m
                JOIN "User" u ON u.id = m.user_id AND u.is_active
                WHERE m.site_id = $1 AND m.user_id <> $2 AND m.access_suspended_at IS NULL
            )
            SELECT 'Calendar' AS label FROM "SiteCalendarSubscription" s
            JOIN active_members a ON a.user_id = s.created_by_user_id WHERE s.site_id = $1
            UNION SELECT 'TRMNL' FROM "TrmnlInstallation" t
            JOIN active_members a ON a.user_id = t.installed_by_user_id WHERE t.site_id = $1 AND t.uuid IS NOT NULL
            UNION SELECT CASE WHEN g.kind = 'token' THEN 'Integration token' ELSE g.client_name END
            FROM "OAuthGrantSite" gs JOIN "OAuthGrant" g ON g.id = gs.grant_id
            JOIN active_members u ON u.user_id = g.user_id
            WHERE gs.site_id = $1 AND g.user_id <> $2 AND g.revoked_at IS NULL
              AND g.max_expires_at > now() AND g.session_version = u.session_version
            ORDER BY label`, [siteId, memberId]);
    return result.rows.map(row => row.label);
}
