import { pool, type User, type Site } from '../db';
import { billingColumnSql } from '../utility-service-billing';
import { readableMembersSql } from '../home-membership-access';
import { memberLabel, type MemberIdentity } from '../member-identity';
import { latestStoredSampleSql } from '../latest-stored-sample-sql';
import { siteMembershipEnabled } from '../site-membership-flag';
import { decryptUserTokens } from '../tesla-credential-storage';

export interface UserWithSites extends User {
    sites: Site[];
    has_trmnl_integration?: boolean;
}

export async function getAllUsers(options: { includeTokens?: boolean } = {}): Promise<UserWithSites[]> {
    const tokenCols = options.includeTokens ? ', u.access_token, u.refresh_token' : '';
    const membership = siteMembershipEnabled();
    const access = membership
        ? 'EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = u.id)'
        : 's.user_id = u.id';
    // Fetch users and check for Trmnl integration in a single query using subquery (efficiently handles the join logic)
    const userRes = await pool.query(`
        SELECT u.id, COALESCE(u.email, u.tesla_email) AS email, u.tesla_email, u.tesla_subject, u.roles, u.is_active, u.auth_status, u.tesla_refresh_state, u.tesla_refresh_started_at, u.last_checked_at, u.auth_lost_at, u.auth_restored_at, u.created_at${tokenCols},
        (NULLIF(u.refresh_token, '') IS NOT NULL) AS has_refresh_token,
        EXISTS (
            SELECT 1
            FROM "TrmnlInstallation" ti
            JOIN "Site" s ON s.id = ti.site_id
            WHERE ${access}
        ) as has_trmnl_integration,
        (
            SELECT MAX(${latestStoredSampleSql('s.id')}) FROM "Site" s WHERE ${access}
        ) as last_data_import
        FROM "User" u
        ORDER BY last_data_import DESC NULLS LAST, u.is_active DESC
    `);
    const users = (userRes.rows as (User & { has_trmnl_integration: boolean; last_data_import: string | null; has_refresh_token: boolean })[])
        .map(user => decryptUserTokens(user, user.id));

    // A shared home appears once per membership. Preserve query order within each account.
    const siteRes = await pool.query(membership
        ? `SELECT s.id, m.user_id, s.name, s.utility, s.updated, s.installed, s.timezone, ${billingColumnSql('billing_start_day', 's')}, s.timezone_display_mode
           FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id`
        : `SELECT id, user_id, name, utility, updated, installed, timezone, ${billingColumnSql('billing_start_day')}, timezone_display_mode FROM "Site"`);
    const byAccount = new Map<string, Site[]>();
    for (const site of siteRes.rows as Site[]) {
        if (site.user_id == null) continue;
        const sites = byAccount.get(site.user_id);
        if (sites) sites.push(site);
        else byAccount.set(site.user_id, [site]);
    }
    return users.map(user => ({ ...user, sites: byAccount.get(user.id) ?? [] }));

}

/** Display names and masked addresses for the shared home. */
export async function getSiteMemberEmails(siteId: string): Promise<string[]> {
    if (!siteMembershipEnabled()) return [];
    const { rows } = await pool.query<MemberIdentity>(`
        SELECT u.display_name AS name, COALESCE(u.email, u.tesla_email) AS email
        FROM "User" u
        JOIN ${readableMembersSql()} m ON m.user_id = u.id
        WHERE m.site_id = $1 AND m.access_suspended_at IS NULL AND u.is_active
        ORDER BY lower(COALESCE(u.email, u.tesla_email)), u.id
    `, [siteId]);
    return rows.map(memberLabel);
}
