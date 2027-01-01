import { retainedMembersSql, readableMembersSql } from '@/lib/home-membership-access';
import { userSitesPredicate } from '@/lib/site-repo';
import { recordErasure, transferTombstones } from '@/lib/history-archive/erasure';
import { memberLabel, type MemberIdentity } from '@/lib/member-identity';
import { isSafeDeletionSelection } from '@/features/account-deletion/contracts/deletion';
import { RESERVE_CHECK_SUPERSEDED } from '@/features/battery-saver/server/battery-hold-repo';
import { pool } from '@/lib/db';

import { ActiveBatterySaverError, lockBatterySaverSites, OTHER_USABLE_MEMBER_EXISTS } from '@/features/battery-saver/server/battery-saver-guard';
export { ActiveBatterySaverError } from '@/features/battery-saver/server/battery-saver-guard';

export interface SiteDeletionOverview {
    id: string;
    name: string;
    shared: boolean;
    hasOtherUsableMember: boolean;
    /** Masked member labels, oldest member first. */
    otherMembers: string[];
    activeHoldOriginalReserve: number | null;
}

export interface AccountDeletionCommitResult {
    deletedSiteIds: string[];
    survivingSiteIds: string[];
}

export class AccountDeletionRepo {
    /**
     * Lists the sites the user belongs to, whether another member shares each site,
     * whether another usable member could restore Battery Saver, and the active
     * Battery Saver original reserve if any.
     */
    async getSitesForDeletion(userId: string, view: 'internal' | 'customer' = 'internal'): Promise<SiteDeletionOverview[]> {
        const { rows } = await pool.query<{
            id: string;
            name: string;
            shared: boolean;
            has_other_usable_member: boolean;
            other_members: MemberIdentity[];
            original_reserve: number | null;
        }>(`
            SELECT s.id, s.name,
                EXISTS (SELECT 1 FROM ${retainedMembersSql('account-deletion')} m WHERE m.site_id = s.id AND m.user_id <> $1) AS shared,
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

    /**
     * Removes the account, its memberships, its TRMNL installations, and any site
     * where this user was the last member.
     *
     * Returns awaiting_readback without removing data when a restoration still
     * needs confirmation. Only an exhausted readback may be rescheduled.
     * Locking User and Site rows in deterministic id order serializes concurrent
     * member deletions and blocks new holds or memberships until commit.
     */
    async deleteAccount(userId: string, legacySelection?: unknown): Promise<AccountDeletionCommitResult | 'awaiting_readback'> {
        if (!isSafeDeletionSelection(legacySelection)) throw new Error('Invalid deletion selection');
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const userRes = await client.query('SELECT id FROM "User" WHERE id = $1 FOR UPDATE', [userId]);
            if (userRes.rowCount === 0) {
                await client.query('COMMIT');
                return { deletedSiteIds: [], survivingSiteIds: [] };
            }

            const { allSiteIds, sitesNeedingRestore } = await lockBatterySaverSites(client, userId, [], true, 'account-deletion');

            // The status transition schedules readback in the same transaction. A prior
            // start confirmation cannot stand in for the restore. Historical holds
            // predating verification have neither a scheduled check nor an outcome.
            // Exhausted checks only retry within 24 hours and while the site still has
            // a usable Tesla grant, so an old manual reserve change or disconnected
            // Tesla account cannot permanently block account deletion.
            if (sitesNeedingRestore.length > 0) {
                const pending = await client.query<{ id: string }>(`
                    SELECT h.id FROM "BatteryHold" h
                    WHERE h.site_id = ANY($1::text[]) AND h.status = 'restored'
                      AND (
                        h.verify_due_at IS NOT NULL
                        OR (
                          (h.verify_attempts > 0 OR h.verify_result IS NOT NULL)
                          AND h.restored_at >= now() - interval '24 hours'
                          AND EXISTS (
                            SELECT 1 FROM "SiteMember" m JOIN "User" u ON u.id = m.user_id
                            WHERE m.site_id = h.site_id AND m.access_suspended_at IS NULL AND u.is_active = true
                              AND NULLIF(u.refresh_token, '') IS NOT NULL
                              AND u.auth_status IS DISTINCT FROM 'revoked'
                              AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
                              AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
                          )
                        )
                      )
                      AND h.verify_result IS DISTINCT FROM 'confirmed'
                      AND NOT ${RESERVE_CHECK_SUPERSEDED}
                    ORDER BY h.id FOR UPDATE OF h
                `, [sitesNeedingRestore]);
                if (pending.rows.length > 0) {
                    // A user retry after exhausted checks requests one more read, never
                    // another write. Leave existing deadlines, owners and evidence intact.
                    await client.query(`
                        UPDATE "BatteryHold" SET verify_due_at = clock_timestamp()
                        WHERE id = ANY($1::bigint[]) AND verify_due_at IS NULL AND verify_owner IS NULL
                    `, [pending.rows.map(row => row.id)]);
                    // Only the retry schedule can have changed at this point.
                    await client.query('COMMIT');
                    return 'awaiting_readback';
                }
            }

            await client.query('DELETE FROM "MobileLoginHandoff" WHERE user_id = $1', [userId]);
            // Everything this user installed, whatever their current memberships: the installation
            // token works without the account, so it must not outlive it.
            await client.query('DELETE FROM "TrmnlInstallation" WHERE installed_by_user_id = $1', [userId]);
            // Legacy attributed places may predate the membership constraint. Remove
            // them even on former homes, leaving unattributed and other members’ places alone.
            await client.query('DELETE FROM "SiteIgnoredLocation" WHERE created_by_user_id = $1', [userId]);
            // Calendars this user subscribed, on every site: the secret .ics URL is theirs, so it goes
            // with them even when a shared site stays. Their trip forecasts cascade.
            // Other calendars on those sites may have trips chained through the removed stops: clear their
            // "parsed today" so the next sync re-reads them and re-plans the site.
            await client.query(
                `UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL
                 WHERE created_by_user_id IS DISTINCT FROM $1
                   AND site_id IN (SELECT site_id FROM "SiteCalendarSubscription" WHERE created_by_user_id = $1)`,
                [userId],
            );
            await client.query('DELETE FROM "SiteCalendarSubscription" WHERE created_by_user_id = $1', [userId]);
            const goneRes = await client.query<{ id: string }>(`
                SELECT s.id FROM "Site" s
                WHERE s.id = ANY($1::text[])
                  AND NOT EXISTS (SELECT 1 FROM ${retainedMembersSql('account-deletion')} m WHERE m.site_id = s.id AND m.user_id <> $2)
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

            // Capture current Tesla membership aliases before removing the last member.
            if (deletedSiteIds.length > 0) await recordErasure(client, deletedSiteIds);
            await client.query(
                'DELETE FROM "SiteMember" WHERE user_id = $1',
                [userId],
            );

            if (deletedSiteIds.length > 0) {
                // EnergyDaySummary has NO ACTION keys to Tariff and TariffSchedule. Removing
                // archives first removes the summaries, so the Site cascade cannot fail on
                // them whichever order its triggers fire in.
                await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[])', [deletedSiteIds]);
                await client.query('DELETE FROM "Site" WHERE id = ANY($1::text[])', [deletedSiteIds]);
                await transferTombstones(client, deletedSiteIds);
            }

            // Mirror accountForConfirmedEmail: a confirmed address takes precedence.
            // Tesla can claim an address only when there is no confirmed owner.
            await client.query(`
                DELETE FROM "EmailChallenge" c USING "User" u
                WHERE u.id = $1 AND c.purpose = 'sign_in' AND c.user_id IS NULL
                  AND (
                      (u.email_verified_at IS NOT NULL AND lower(c.email) = lower(u.email))
                      OR ((u.email IS NULL OR u.email_verified_at IS NULL)
                          AND lower(c.email) = lower(u.tesla_email)
                          AND NOT EXISTS (
                              SELECT 1 FROM "User" owner
                              WHERE owner.email_verified_at IS NOT NULL AND lower(owner.email) = lower(c.email)
                          ))
                  )
            `, [userId]);
            await client.query('DELETE FROM "User" WHERE id = $1', [userId]);
            await client.query('COMMIT');
            return { deletedSiteIds, survivingSiteIds };
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
    }
}
