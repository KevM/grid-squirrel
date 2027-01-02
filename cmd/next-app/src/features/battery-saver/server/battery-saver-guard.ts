import { startClaimKeySql } from './start-claim-key';
import { retainedMembersSql } from '@/lib/home-membership-access';
import type { PoolClient } from 'pg';

export class ActiveBatterySaverError extends Error {
    constructor() {
        super('Battery Saver is active on a site with no other usable member');
        this.name = 'ActiveBatterySaverError';
    }
}

export const OTHER_USABLE_MEMBER_EXISTS = `
    EXISTS (
        SELECT 1 FROM "SiteMember" m
        JOIN "User" u ON u.id = m.user_id
        WHERE m.site_id = s.id AND m.user_id <> $1 AND m.access_suspended_at IS NULL
          AND u.is_active = true AND NULLIF(u.refresh_token, '') IS NOT NULL
          AND u.auth_status IS DISTINCT FROM 'revoked'
          AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
          AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
          AND (m.commands_denied_at IS NULL OR m.commands_denied_at < now() - interval '7 days')
    )`;

/**
 * Call after locking the user and keep the locks through credential removal.
 * BatteryHoldRepo.claimStart takes a conflicting share lock on these sites.
 */
export async function lockBatterySaverSites(
    client: PoolClient, userId: string, deleteSiteIds: string[], allowFailover = true,
    purpose?: 'account-deletion',
) {
    // Only account erasure uses the cutoff association. It grants no read or command access.
    const targets = `
        SELECT site_id FROM ${retainedMembersSql(purpose)} owned WHERE user_id = $1
        UNION SELECT id FROM "Site" WHERE user_id = $1
        ${purpose === 'account-deletion' ? `
        UNION SELECT c.energy_system_id FROM "LegacyCutoffSystem" c
            JOIN "Site" retired ON retired.id = c.energy_system_id
            WHERE c.account_id = $1 AND retired.legacy_retired_at IS NOT NULL` : ''}`;
    // Lock the sites in their own statement. Membership predicates are computed
    // afterwards, in a fresh snapshot, so a concurrent member's committed disconnect or deletion
    // is visible and cannot leave has_other_usable_member stale.
    await client.query(`
        SELECT s.id FROM "Site" s
        WHERE s.id IN (
            ${targets}
        )
        ORDER BY s.id
        FOR UPDATE
    `, [userId]);

    const sites = await client.query<{
        id: string;
        claim_key: string;
        has_other_usable_member: boolean;
    }>(`
        SELECT s.id,
            ${startClaimKeySql('s')} AS claim_key,
            ${OTHER_USABLE_MEMBER_EXISTS} AS has_other_usable_member
        FROM "Site" s
        WHERE s.id IN (
            ${targets}
        )
        ORDER BY s.id
    `, [userId]);

    const allSiteIds = sites.rows.map(row => row.id);
    const forcedDelete = new Set(deleteSiteIds.filter(id => allSiteIds.includes(id)));
    // Where the site goes away, or no other usable member could restore, an active
    // Battery Saver session would be stranded.
    const sitesNeedingRestore = sites.rows
        .filter(row => !allowFailover || !row.has_other_usable_member || forcedDelete.has(row.id))
        .map(row => row.id);
    // An in-flight start by the departing member must finish before they disconnect, whoever else
    // remains: its hold insert and compensating restore both need their membership.
    const claimKeys = sites.rows.map(row => row.claim_key);

    // Check claims first. If a start just released its claim, the next snapshot
    // must see the active hold it inserted before release.
    if (claimKeys.length > 0) {
        const activeClaims = await client.query(
            `SELECT 1 FROM "BatteryHoldStartClaim" WHERE claim_key = ANY($1::text[]) AND expires_at > clock_timestamp() LIMIT 1`,
            [claimKeys],
        );
        if (activeClaims.rows.length > 0) throw new ActiveBatterySaverError();
    }

    if (sitesNeedingRestore.length > 0) {
        const activeHolds = await client.query(
            `SELECT 1 FROM "BatteryHold" WHERE site_id = ANY($1::text[]) AND status = 'active' LIMIT 1`,
            [sitesNeedingRestore],
        );
        if (activeHolds.rows.length > 0) throw new ActiveBatterySaverError();
    }

    return { allSiteIds, forcedDelete, sitesNeedingRestore };
}
