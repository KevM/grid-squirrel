import type { PoolClient } from 'pg';
import { retainedMembersSql, readableMembersSql } from '@/lib/home-membership-access';
import { userSitesPredicate } from '@/lib/site-repo';
import { memberLabel, type MemberIdentity } from '@/lib/member-identity';
import { pool } from '@/lib/db';
import { ActiveBatterySaverError, OTHER_USABLE_MEMBER_EXISTS } from '@/features/battery-saver/server/battery-saver-guard';

export interface SiteDeletionOverview {
    id: string;
    name: string;
    shared: boolean;
    hasOtherUsableMember: boolean;
    /** Masked member labels, oldest member first. */
    otherMembers: string[];
    activeHoldOriginalReserve: number | null;
}

// Both the review and the locked removal must count the same retained members.
function hasOtherMember(user: '$1' | '$2') {
    return `EXISTS (SELECT 1 FROM ${retainedMembersSql('account-deletion')} m WHERE m.site_id = s.id AND m.user_id <> ${user})`;
}

/**
 * Lists the sites the user belongs to, whether another member shares each site,
 * whether another usable member could restore Battery Saver, and the active
 * Battery Saver original reserve if any.
 */
export async function getSitesForDeletion(userId: string, view: 'internal' | 'customer' = 'internal'): Promise<SiteDeletionOverview[]> {
    const { rows } = await pool.query<{
        id: string;
        name: string;
        shared: boolean;
        has_other_usable_member: boolean;
        other_members: MemberIdentity[];
        original_reserve: number | null;
    }>(`
        SELECT s.id, s.name,
            ${hasOtherMember('$1')} AS shared,
            ${OTHER_USABLE_MEMBER_EXISTS} AS has_other_usable_member,
            ARRAY(
                SELECT jsonb_build_object('name', u.display_name, 'email', COALESCE(u.email, u.tesla_email))
                FROM ${readableMembersSql()} m JOIN "User" u ON u.id = m.user_id
                WHERE m.site_id = s.id AND m.user_id <> $1 AND m.access_suspended_at IS NULL AND u.is_active
                ORDER BY m.joined_at, u.id
            ) AS other_members,
            h.original_reserve
        FROM "Site" s
        LEFT JOIN LATERAL (
            SELECT original_reserve FROM "BatteryHold"
            WHERE site_id = s.id AND status = 'active'
            ORDER BY created_at DESC LIMIT 1
        ) h ON true
        WHERE s.id IN (
            SELECT site_id FROM ${retainedMembersSql('account-deletion')} owned WHERE user_id = $1
            UNION
            SELECT id FROM "Site" WHERE user_id = $1
        )
        ${view === 'customer' ? `AND s.id IN (SELECT id FROM "Site" WHERE ${userSitesPredicate()})` : ''}
        ORDER BY s.id
    `, [userId]);

    return rows.map(row => ({
        id: row.id,
        name: row.name,
        shared: row.shared,
        hasOtherUsableMember: row.has_other_usable_member,
        otherMembers: row.other_members.map(memberLabel),
        activeHoldOriginalReserve: row.original_reserve === null ? null : Number(row.original_reserve),
    }));
}

export async function classifyLockedSites(
    client: PoolClient, userId: string, allSiteIds: string[], sitesNeedingRestore: string[],
) {
    const goneRes = await client.query<{ id: string }>(`
        SELECT s.id FROM "Site" s
        WHERE s.id = ANY($1::text[])
          AND NOT ${hasOtherMember('$2')}
        ORDER BY s.id
    `, [allSiteIds, userId]);
    const deletedSiteIds = goneRes.rows.map(row => row.id);
    // A membership removal outside this lock protocol could invalidate a
    // handoff. Retry with a fresh safety check instead of skipping readback.
    if (deletedSiteIds.some(id => !sitesNeedingRestore.includes(id))) {
        throw new ActiveBatterySaverError();
    }
    const deletedSet = new Set(deletedSiteIds);
    const survivingSiteIds = allSiteIds.filter(id => !deletedSet.has(id));
    return { deletedSiteIds, survivingSiteIds };
}
