import { startClaimKeySql } from '@/features/battery-saver/server/start-claim-key';
import { pool } from './db';
import { retainedMembersSql } from './home-membership-access';
import { LISTED_HOLD_REPLACEMENT, LISTED_PAUSED_HARDWARE, PAUSED_SITE_IDS } from './history-archive/paused-alias';
import { sweepAfterDeletion } from './history-archive/post-delete-sweep';
import { HistoryOnboardingRepo } from './history-onboarding-repo';
import { accountFingerprint, logEvent } from './observability';
import { expiredMembership } from './site-membership-expiry';
import { siteMembershipEnabled } from './site-membership-flag';

export class SiteMembershipLifecycle {
    constructor(private readonly invalidateCache: (siteId: string) => void) {}

    /** Move a broken site connection to a usable member, without disturbing a healthy grant. */
    async repairConnection(siteId: string): Promise<string | null> {
        const moved = await this.repairConnections(siteId);
        return moved[0]?.user_id ?? null;
    }

    /** Batch failover before cron site selection; each site's candidate is chosen independently. */
    async repairAllConnections(): Promise<number> {
        return (await this.repairConnections(null)).length;
    }

    private async repairConnections(siteId: string | null): Promise<{ site_id: string; user_id: string }[]> {
        if (!siteMembershipEnabled()) return [];
        const { rows } = await pool.query<{ site_id: string; previous_user_id: string | null; user_id: string }>(`
            WITH site_state AS (
                SELECT s.id, s.tesla_connection_user_id AS previous_user_id,
                       old.auth_lost_at AS previous_auth_lost_at, s.last_live_refresh_at
                FROM "Site" s
                LEFT JOIN "User" old ON old.id = s.tesla_connection_user_id
                WHERE ($1::text IS NULL OR s.id = $1) AND (
                    s.tesla_connection_user_id IS NULL OR old.id IS NULL
                    OR EXISTS (SELECT 1 FROM "SiteMember" held WHERE held.site_id=s.id
                        AND held.user_id=old.id AND held.access_suspended_at IS NOT NULL)
                    OR old.is_active IS NOT TRUE OR old.refresh_token IS NULL
                    OR old.refresh_token = '' OR old.auth_status = 'revoked'
                    OR old.tesla_refresh_state IN ('uncertain', 'reconnect_required')
                )
            ), candidate AS (
                SELECT state.id, next.user_id FROM site_state state
                CROSS JOIN LATERAL (
                    SELECT m.user_id FROM "SiteMember" m
                    JOIN "User" u ON u.id = m.user_id
                    WHERE m.site_id = state.id AND m.access_suspended_at IS NULL
                      AND u.is_active = true AND NULLIF(u.refresh_token, '') IS NOT NULL
                      AND u.auth_status IS DISTINCT FROM 'revoked'
                      AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
                      AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
                    ORDER BY (m.commands_denied_at IS NOT NULL), m.joined_at, m.user_id
                    LIMIT 1
                ) next
            ), moved AS (
                UPDATE "Site" s SET tesla_connection_user_id = c.user_id,
                    user_id = c.user_id,
                    connection_lost_at = COALESCE(state.previous_auth_lost_at,
                        CASE WHEN state.last_live_refresh_at > 0
                             THEN to_timestamp(state.last_live_refresh_at::double precision / 1000) END),
                    connection_restored_at = now()
                FROM site_state state JOIN candidate c ON c.id = state.id
                WHERE s.id = state.id
                  AND s.tesla_connection_user_id IS NOT DISTINCT FROM state.previous_user_id
                  AND s.tesla_connection_user_id IS DISTINCT FROM c.user_id
                RETURNING s.id AS site_id, state.previous_user_id, c.user_id
            ) SELECT site_id, previous_user_id, user_id FROM moved
        `, [siteId]);
        const accountId = (id: string | null) => id ? accountFingerprint(id) : null;
        for (const moved of rows) {
            this.invalidateCache(moved.site_id);
            logEvent('info', 'site.connection.moved', { siteId: moved.site_id,
                previousAccountId: accountId(moved.previous_user_id), accountId: accountId(moved.user_id) });
            await new HistoryOnboardingRepo().resumePausedForSite(moved.site_id).catch(() => 0);
        }
        return rows;
    }

    async suspendMember(siteId: string, userId: string, teslaId: string, observed: Date) {
        const result = await pool.query(`UPDATE "SiteMember" SET access_suspended_at = $4
            WHERE site_id = $1 AND user_id = $2 AND tesla_energy_site_id = $3
              AND last_seen_in_tesla_at < $4 AND (access_suspended_at IS NULL OR access_suspended_at < $4)`,
        [siteId, userId, teslaId, observed]);
        await this.repairConnection(siteId);
        return result.rowCount === 1;
    }

    /** Record a successful product-list observation without moving an ID changed by another login. */
    async touchMember(siteId: string, userId: string, teslaId: string, fetchedAt: Date, confirmedProvisionalAlias = false): Promise<boolean> {
        const result = await pool.query(`UPDATE "SiteMember"
            SET last_seen_in_tesla_at = GREATEST(last_seen_in_tesla_at, $4::timestamptz),
                access_suspended_at = CASE WHEN access_suspended_at > $4
                    OR (access_suspended_at = $4 AND NOT $5::boolean) THEN access_suspended_at END
            WHERE site_id = $1 AND user_id = $2 AND tesla_energy_site_id = $3`,
        [siteId, userId, teslaId, fetchedAt, confirmedProvisionalAlias]);
        return result.rowCount === 1;
    }

    /** Remove only the membership checked by an older successful product list. Site history survives. */
    async removeMemberIfMissing(siteId: string, userId: string, teslaId: string, fetchedAt: Date): Promise<boolean> {
        return this.removeMember(siteId, userId, teslaId, fetchedAt, 'missing');
    }

    /** Undo access committed before an initial import identified a paused home. */
    async removePausedPlaceholder(siteId: string, userId: string, fetchedAt: Date, teslaId = siteId): Promise<boolean> {
        return this.removeMember(siteId, userId, teslaId, fetchedAt, 'paused');
    }

    /** An old dead grant can leave only when another member was recently seen on Tesla. */
    async removeDeadMember(siteId: string, userId: string, teslaId: string): Promise<boolean> {
        return this.removeMember(siteId, userId, teslaId, new Date(), 'dead');
    }

    private async removeMember(siteId: string, userId: string, teslaId: string,
        fetchedAt: Date, reason: 'missing' | 'paused' | 'dead'): Promise<boolean> {
        const deadGrant = reason === 'dead';
        const client = await pool.connect();
        let removed = false;
        let endedHold = false;
        try {
            await client.query('BEGIN');
            if (deadGrant) await client.query('SELECT id FROM "User" WHERE id = $1 FOR UPDATE', [userId]);
            await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
            const observedCondition = reason === 'paused'
                ? `AND last_seen_in_tesla_at = $4::timestamptz
                   AND NOT EXISTS (SELECT 1 FROM "Tariff" WHERE site_id = $1 AND is_current)`
                : `AND site_id NOT IN (${PAUSED_SITE_IDS})
                   AND last_seen_in_tesla_at < $4::timestamptz
                   AND (access_suspended_at IS NULL OR access_suspended_at < $4)`;
            const result = deadGrant
                ? await client.query(`DELETE FROM "SiteMember" m USING "Site" s, "User" u
                    WHERE m.site_id = $1 AND m.user_id = $2 AND m.tesla_energy_site_id = $3
                      AND s.id = m.site_id AND u.id = m.user_id AND ${expiredMembership}
                    RETURNING m.site_id`, [siteId, userId, teslaId])
                : await client.query(`DELETE FROM "SiteMember"
                    WHERE site_id = $1 AND user_id = $2 AND tesla_energy_site_id = $3
                      ${observedCondition} RETURNING site_id`, [siteId, userId, teslaId, fetchedAt]);
            if (result.rowCount === 1) {
                removed = true;
                if (reason === 'paused') {
                    // Undo the provisional explicit Admin seeded by seed_home_creator for an
                    // un-imported placeholder so it cannot outlive the pause or block account folding.
                    await client.query(`DELETE FROM "HomeMembership" h
                        USING "Site" s, "UtilityService" u
                        WHERE s.id = $1 AND s.utility_service_id = u.id
                          AND h.home_id = u.home_id AND h.account_id = $2
                          AND s.created_by_user_id = $2
                          AND h.role = 'admin' AND h.basis = 'explicit' AND h.confirmed_by_account_id IS NULL
                          AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id)`, [siteId, userId]);
                    await client.query(`UPDATE "Site" SET created_by_user_id = NULL
                        WHERE id = $1 AND created_by_user_id = $2
                          AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = $1)`, [siteId, userId]);
                }
                await client.query(`UPDATE "Site" SET user_id = NULL
                    WHERE id = $1 AND user_id = $2`, [siteId, userId]);
                await client.query(`UPDATE "BatteryHoldActivity" a
                    SET delivery_state = 'disabled', disabled_reason = 'membership_removed',
                        push_token = NULL, claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
                    FROM "BatteryHold" h
                    WHERE h.id = a.hold_id AND h.site_id = $1 AND a.user_id = $2`, [siteId, userId]);
                await client.query(`DELETE FROM "TrmnlInstallation"
                    WHERE site_id = $1 AND installed_by_user_id = $2`, [siteId, userId]);
                const ended = await client.query(`UPDATE "BatteryHold" h
                    SET status = 'cancelled', restore_reason = 'no_members', restored_at = now()
                    WHERE h.site_id = $1 AND h.status = 'active'
                      AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = $1)`, [siteId]);
                endedHold = (ended.rowCount ?? 0) > 0;
                // Last member gone: start the retention clock and release the hardware once
                // another site that has a member owns it.
                await client.query(`UPDATE "Site" s
                    SET orphaned_at = COALESCE(s.orphaned_at, now()),
                        tesla_hardware_id = CASE
                            WHEN s.tesla_hardware_id IS NOT NULL AND EXISTS (
                                SELECT 1 FROM "Site" other
                                JOIN "SiteMember" m ON m.site_id = other.id
                                WHERE other.id <> s.id AND other.tesla_hardware_id = s.tesla_hardware_id
                            ) THEN NULL
                            ELSE s.tesla_hardware_id
                        END
                    WHERE s.id = $1
                      AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id)`, [siteId]);
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        if (removed) {
            this.invalidateCache(siteId);
            logEvent('info', 'site.member.removed', {
                siteId, accountId: accountFingerprint(userId),
            });
            if (endedHold) logEvent('warn', 'battery-hold.ended-no-members', { siteId });
            await this.repairConnection(siteId);
        }
        return removed;
    }

    async assignSiteToUser(siteId: string, userId: string): Promise<void> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const site = await client.query('SELECT id FROM "Site" WHERE id = $1 FOR UPDATE', [siteId]);
            if (site.rowCount !== 1) throw new Error(`Site ${siteId} not found`);
            const pause = await client.query(`SELECT $1::text IN (${PAUSED_SITE_IDS}) AS paused`, [siteId]);
            if (pause.rows[0]?.paused) throw Object.assign(new Error('Home archive erasure pending'), { code: 'GS001' });
            // Before the sharing cutover there is exactly one member per row.
            await client.query('DELETE FROM "SiteMember" WHERE site_id = $1 AND user_id <> $2', [siteId, userId]);
            await client.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
                VALUES ($1, $2, $1)
                ON CONFLICT (site_id, user_id) DO UPDATE
                SET tesla_energy_site_id = EXCLUDED.tesla_energy_site_id,
                    last_seen_in_tesla_at = now()`, [siteId, userId]);
            await client.query('UPDATE "Site" SET user_id = $1, tesla_connection_user_id = $1, orphaned_at = NULL WHERE id = $2', [userId, siteId]);
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        this.invalidateCache(siteId);
    }

    /** A successful product list is the authority for the pre-sharing owner rows. */
    async removeSitesMissingFromTesla(userId: string, listedTeslaIds: string[], fetchedAt: Date): Promise<string[]> {
        const { rows } = await pool.query<{ site_id: string }>(`
            WITH candidates AS MATERIALIZED (
                SELECT m.site_id, m.tesla_energy_site_id,
                    m.tesla_energy_site_id = ANY($2::text[]) OR ${LISTED_PAUSED_HARDWARE} AS listed,
                    m.site_id IN (${PAUSED_SITE_IDS}) OR EXISTS (SELECT 1 FROM unnest($2::text[]) listed(id)
                        JOIN "ArchiveErasure" e ON e.verified_at IS NULL AND
                            (listed.id = e.site_id OR sha256(convert_to(listed.id, 'UTF8')) = ANY(e.alias_digests))
                        WHERE e.hardware_digest IS NULL OR NOT COALESCE(s.tesla_hardware_id ~ '[^[:space:]]', false)
                    ) OR ${LISTED_HOLD_REPLACEMENT} AS uncertain
                FROM "SiteMember" m JOIN "Site" s ON s.id = m.site_id
                WHERE m.user_id = $1
            ), reconciled AS (
                UPDATE "SiteMember" m SET access_suspended_at =
                    CASE WHEN c.listed THEN NULL ELSE $3::timestamptz END,
                    last_seen_in_tesla_at = CASE WHEN c.listed THEN GREATEST(m.last_seen_in_tesla_at, $3)
                        ELSE m.last_seen_in_tesla_at END
                FROM candidates c WHERE m.site_id=c.site_id AND m.user_id=$1
                  AND m.tesla_energy_site_id=c.tesla_energy_site_id
                  AND (c.uncertain OR c.listed)
                  AND (m.access_suspended_at IS NULL OR m.access_suspended_at < $3)
                  AND (m.last_seen_in_tesla_at < $3 OR c.listed)
            ), removed AS (
                DELETE FROM "SiteMember"
                WHERE user_id = $1
                  AND (site_id, tesla_energy_site_id) IN (SELECT site_id, tesla_energy_site_id FROM candidates WHERE NOT uncertain AND NOT listed)
                  AND NOT (tesla_energy_site_id = ANY($2::text[]))
                  AND (access_suspended_at IS NULL OR access_suspended_at < $3)
                  AND last_seen_in_tesla_at < $3
                RETURNING site_id
            )
            UPDATE "Site" s SET
                user_id = CASE WHEN s.user_id = $1 THEN NULL ELSE s.user_id END,
                orphaned_at = CASE
                    -- The CTE's deletes are invisible here, and every removed row is this user's,
                    -- so any other member's row means the site still has someone.
                    WHEN NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id <> $1)
                    THEN COALESCE(s.orphaned_at, now())
                    ELSE s.orphaned_at
                END
            FROM removed r
            WHERE s.id = r.site_id
            RETURNING s.id AS site_id
        `, [userId, listedTeslaIds, fetchedAt]);
        for (const row of rows) this.invalidateCache(row.site_id);
        return rows.map(row => row.site_id);
    }

    /**
     * Permanently deletes memberless sites orphaned for more than 30 days. Archives go first so
     * their summaries cascade before the Site row (and its tariffs) disappear.
     */
    async purgeOrphanedSites(limit = 20): Promise<string[]> {
        const client = await pool.connect();
        let purgedIds: string[] = [];
        try {
            await client.query('BEGIN');
            const eligible = await client.query<{ id: string }>(`
                SELECT s.id
                FROM "Site" s
                WHERE s.orphaned_at < now() - interval '30 days'
                  AND NOT EXISTS (SELECT 1 FROM ${retainedMembersSql('orphan-purge')} m WHERE m.site_id = s.id)
                  AND NOT EXISTS (
                      SELECT 1 FROM "BatteryHoldStartClaim" c
                      WHERE c.claim_key = ${startClaimKeySql('s')}
                        AND c.expires_at > clock_timestamp()
                  )
                ORDER BY s.id
                LIMIT $1
                FOR UPDATE
            `, [limit]);
            purgedIds = eligible.rows.map(row => row.id);
            if (purgedIds.length > 0) {
                await client.query("SELECT set_config('pwusage.archive_delete_now', 'on', true)");
                await client.query('DELETE FROM "EnergyDayArchive" WHERE site_id = ANY($1::text[])', [purgedIds]);
                await client.query('DELETE FROM "Site" WHERE id = ANY($1::text[])', [purgedIds]);
            }
            await client.query('COMMIT');
        } catch (error) {
            await client.query('ROLLBACK');
            throw error;
        } finally {
            client.release();
        }
        for (const id of purgedIds) this.invalidateCache(id);
        if (purgedIds.length > 0) {
            await sweepAfterDeletion(purgedIds);
            logEvent('info', 'site.orphaned.purged', { purgedCount: purgedIds.length, siteIds: purgedIds });
        }
        return purgedIds;
    }
}
