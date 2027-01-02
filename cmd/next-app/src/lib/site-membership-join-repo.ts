import { learnPausedIdentity, LISTED_HOLD_REPLACEMENT, LISTED_PAUSED_HARDWARE, PAUSED_LOCAL_IDS, PAUSED_SITE_IDS, rememberPausedAlias } from './history-archive/paused-alias';
import { createHash, randomUUID } from 'node:crypto';
import { pool } from './db';
import { logEvent } from './observability';
import { homeReadMode } from './home-membership-access';
import { SiteRepo } from './site-repo';
import type { EnergySiteInfo } from './tesla-fleet-contract';

export interface HardwareMember {
    site_id: string;
    user_id: string;
    tesla_energy_site_id: string;
    is_active: boolean;
    refresh_token: string | null;
    auth_status: string | null;
    tesla_refresh_state: string | null;
}

interface LoginMembership {
    site_id: string;
    tesla_energy_site_id: string;
    paused: boolean;
    listed_alias: boolean;
    held_replacement: boolean;
    missing_hardware: boolean;
    suspended: boolean;
}

export type MembershipDecision =
    | { kind: 'mapped' | 'reinvite' | 'joined' | 'fresh'; siteId: string }
    | { kind: 'retry' }
    | { kind: 'blocked' };

const memberKey = (member: HardwareMember) => `${member.site_id}\0${member.user_id}\0${member.tesla_energy_site_id}`;

export class SiteMembershipJoinRepo {
    async isPendingErasureId(teslaId: string, hardwareId: string | null = null): Promise<boolean> {
        const result = await pool.query(`
            SELECT 1 FROM "ArchiveErasure" WHERE verified_at IS NULL
              AND (site_id = $1 OR sha256(convert_to($1, 'UTF8')) = ANY(alias_digests)
                   OR hardware_digest = sha256(convert_to(btrim($2), 'UTF8')))
            UNION ALL
            SELECT 1 FROM (${PAUSED_LOCAL_IDS}) local_ids WHERE id = $1
            LIMIT 1`, [teslaId, hardwareId]);
        if (!result.rowCount) return false;
        if (hardwareId) await learnPausedIdentity(pool, teslaId, hardwareId);
        return true;
    }

    async membersForHardware(hardwareId: string): Promise<HardwareMember[]> {
        const { rows } = await pool.query<HardwareMember>(`
            SELECT m.site_id, m.user_id, m.tesla_energy_site_id,
                   u.is_active, u.refresh_token, u.auth_status, u.tesla_refresh_state
            FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
            JOIN "User" u ON u.id = m.user_id
            WHERE s.tesla_hardware_id = $1
            ORDER BY m.last_seen_in_tesla_at DESC, m.joined_at, m.user_id
        `, [hardwareId]);
        return rows;
    }

    async membersForUser(userId: string, listedIds: string[] = []): Promise<LoginMembership[]> {
        const { rows } = await pool.query<LoginMembership>(
            `SELECT m.site_id, m.tesla_energy_site_id, m.site_id IN (${PAUSED_SITE_IDS}) AS paused,
                    ${LISTED_PAUSED_HARDWARE} AS listed_alias, m.access_suspended_at IS NOT NULL AS suspended,
                    ${LISTED_HOLD_REPLACEMENT} AS held_replacement,
                    NOT COALESCE(s.tesla_hardware_id ~ '[^[:space:]]', false) AS missing_hardware
             FROM "SiteMember" m JOIN "Site" s ON s.id = m.site_id WHERE m.user_id = $1`, [userId, listedIds]);
        return rows;
    }

    /** Never replace hardware or apply a late response to a remapped membership. */
    async recordMissingHardware(siteId: string, userId: string, teslaId: string, hardwareId: string) {
        try {
            await pool.query(`UPDATE "Site" s SET tesla_hardware_id = $4
                WHERE s.id = $1 AND NOT COALESCE(s.tesla_hardware_id ~ '[^[:space:]]', false)
                  AND EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id
                      AND m.user_id = $2 AND m.tesla_energy_site_id = $3)`,
            [siteId, userId, teslaId, hardwareId]);
        } catch (error) {
            await rememberPausedAlias(pool, error, teslaId, hardwareId);
            throw error;
        }
    }

    async markChecked(userId: string, fetchedAt: Date): Promise<void> {
        await pool.query(`UPDATE "User" SET memberships_checked_at = GREATEST(
            COALESCE(memberships_checked_at, '-infinity'::timestamptz), $2::timestamptz)
            WHERE id = $1`, [userId, fetchedAt]);
    }

    /** All Tesla calls precede this transaction. The hardware lock serializes writes, while
     * the snapshot comparison invalidates a join decision made before another login committed. */
    async commitDecision(params: {
        userId: string; teslaId: string; info: EnergySiteInfo; hardwareId: string | null;
        observedMembers: HardwareMember[]; verifiedSiteId: string | null; fetchedAt: Date;
    }): Promise<MembershipDecision> {
        const { userId, teslaId, info, hardwareId, observedMembers, verifiedSiteId, fetchedAt } = params;
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [hardwareId ?? `site:${teslaId}`]);
            // Take the eventual write lock before reading the cohort. It conflicts
            // with the freeze's SHARE lock even when a candidate row is not yet visible.
            await client.query('LOCK TABLE "SiteMember" IN ROW EXCLUSIVE MODE');
            const cutoff = await client.query<{ authorized: boolean; other_retired_alias: boolean }>(`
                SELECT a.is_active AND a.auth_status='active' AND a.tesla_refresh_state='ready'
                    AND nullif(a.refresh_token,'') IS NOT NULL
                    AND a.tesla_credential_generation > c.credential_generation
                    AND $2::timestamptz >= c.activated_at AS authorized,
                    EXISTS (
                        SELECT FROM "Site" s WHERE s.id=$3 AND s.legacy_retired_at IS NOT NULL
                          AND NOT EXISTS (SELECT FROM "LegacyCutoffSystem" l
                            WHERE l.energy_system_id=s.id AND l.account_id=c.account_id)
                    ) AS other_retired_alias
                FROM "LegacyCutoffAccount" c JOIN "User" a ON a.id=c.account_id
                WHERE c.account_id=$1 AND c.activated_at IS NOT NULL FOR UPDATE OF a`, [userId, fetchedAt, teslaId]);
            const returning = cutoff.rows[0];
            if (returning && !returning.authorized) {
                await client.query('ROLLBACK');
                return { kind: 'blocked' };
            }
            const mapped = await client.query<{ site_id: string }>(`
                SELECT site_id FROM "SiteMember" WHERE user_id = $1 AND tesla_energy_site_id = $2`, [userId, teslaId]);
            if (mapped.rows[0]) {
                await client.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at = GREATEST(last_seen_in_tesla_at, $3),
                    access_suspended_at = CASE WHEN access_suspended_at >= $3 THEN access_suspended_at END
                    WHERE site_id = $1 AND user_id = $2`, [mapped.rows[0].site_id, userId, fetchedAt]);
                await client.query('COMMIT');
                return { kind: 'mapped', siteId: mapped.rows[0].site_id };
            }

            if (hardwareId) {
                const own = await client.query<{ site_id: string }>(`
                    SELECT m.site_id FROM "SiteMember" m JOIN "Site" s ON s.id = m.site_id
                    WHERE m.user_id = $1 AND s.tesla_hardware_id = $2 ORDER BY m.joined_at LIMIT 1`,
                [userId, hardwareId]);
                if (own.rows[0]) {
                    // An older product list must not put back an ID that a newer re-invite replaced:
                    // GREATEST would keep the newer timestamp but not its mapping.
                    await client.query(`UPDATE "SiteMember" SET
                        access_suspended_at = CASE WHEN access_suspended_at >= $4 THEN access_suspended_at END,
                        tesla_energy_site_id = CASE WHEN last_seen_in_tesla_at <= $4 AND (access_suspended_at IS NULL OR access_suspended_at < $4) THEN $3 ELSE tesla_energy_site_id END,
                        last_seen_in_tesla_at = GREATEST(last_seen_in_tesla_at, $4)
                        WHERE site_id = $1 AND user_id = $2`, [own.rows[0].site_id, userId, teslaId, fetchedAt]);
                    await client.query('COMMIT');
                    return { kind: 'reinvite', siteId: own.rows[0].site_id };
                }
                const current = await client.query<HardwareMember>(`
                    SELECT m.site_id, m.user_id, m.tesla_energy_site_id,
                           u.is_active, u.refresh_token, u.auth_status, u.tesla_refresh_state
                    FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
                    JOIN "User" u ON u.id = m.user_id WHERE s.tesla_hardware_id = $1`, [hardwareId]);
                const before = observedMembers.map(memberKey).sort();
                const after = current.rows.map(memberKey).sort();
                if (JSON.stringify(before) !== JSON.stringify(after)) {
                    await client.query('ROLLBACK');
                    return { kind: 'retry' };
                }
            }

            // Never automatically join another customer's history on a fresh start.
            if (returning && !verifiedSiteId && observedMembers.length) {
                await client.query('ROLLBACK');
                return { kind: 'blocked' };
            }

            // Never use the retained-id path to bypass a disabled shared join.
            // Existing mappings and hardware remaps have already returned above.
            const canJoin = async (siteId: string) => {
                if (!homeReadMode()) return !returning && process.env.HOME_AUTOMATIC_JOINS !== 'off';
                // Lock Home before HomeMembership to match retire_home_membership and claim lock order.
                await client.query(`SELECT h.id FROM "Site" s
                    JOIN "UtilityService" us ON us.id=s.utility_service_id
                    JOIN "Home" h ON h.id=us.home_id
                    WHERE s.id=$1 FOR NO KEY UPDATE OF h`, [siteId]);
                const explicit = await client.query(`SELECT FROM "Site" s
                    JOIN "UtilityService" us ON us.id=s.utility_service_id
                    JOIN "HomeMembership" h ON h.home_id=us.home_id AND h.account_id=$2
                    WHERE s.id=$1 AND h.basis='explicit' AND h.suspended_at IS NULL
                      AND NOT EXISTS (SELECT FROM "HomeMembershipRemoval" r
                          WHERE r.home_id=h.home_id AND r.account_id=$2)
                    FOR UPDATE OF h`, [siteId, userId]);
                return !!explicit.rowCount;
            };
            if (verifiedSiteId) {
                // Lock User then Site before Home/HomeMembership/SiteMember to match claim and deletion order.
                const actor = await client.query('SELECT id FROM "User" WHERE id = $1 FOR NO KEY UPDATE', [userId]);
                if (!actor.rowCount) {
                    await client.query('ROLLBACK');
                    return { kind: 'blocked' };
                }
                const target = await client.query<{ tesla_hardware_id: string | null; retired: boolean }>(
                    'SELECT tesla_hardware_id, legacy_retired_at IS NOT NULL AS retired FROM "Site" WHERE id = $1 FOR NO KEY UPDATE',
                    [verifiedSiteId],
                );
                if (!target.rows[0] || target.rows[0].retired
                    || (hardwareId && target.rows[0].tesla_hardware_id !== hardwareId)) {
                    await client.query('ROLLBACK');
                    return { kind: 'retry' };
                }
                if (hardwareId) {
                    const lockedCurrent = await client.query<HardwareMember>(`
                        SELECT m.site_id, m.user_id, m.tesla_energy_site_id,
                               u.is_active, u.refresh_token, u.auth_status, u.tesla_refresh_state
                        FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
                        JOIN "User" u ON u.id = m.user_id WHERE s.tesla_hardware_id = $1`, [hardwareId]);
                    if (JSON.stringify(observedMembers.map(memberKey).sort())
                        !== JSON.stringify(lockedCurrent.rows.map(memberKey).sort())) {
                        await client.query('ROLLBACK');
                        return { kind: 'retry' };
                    }
                }
                if (!await canJoin(verifiedSiteId)) {
                    await client.query('ROLLBACK');
                    return { kind: 'blocked' };
                }
                const present = observedMembers.some(member => member.site_id === verifiedSiteId);
                if (!present) throw new Error('Verified member disappeared before join');
                await client.query(`INSERT INTO "SiteMember"
                    (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
                    VALUES ($1, $2, $3, $4)`, [verifiedSiteId, userId, teslaId, fetchedAt]);
                await client.query('UPDATE "Site" SET orphaned_at = NULL WHERE id = $1', [verifiedSiteId]);
                await client.query('COMMIT');
                new SiteRepo().invalidateCache(verifiedSiteId);
                logEvent('info', 'site.member.joined', { siteId: verifiedSiteId,
                    accountId: createHash('sha256').update(userId).digest('hex').slice(0, 16) });
                return { kind: 'joined', siteId: verifiedSiteId };
            }

            // Removing a site's last member keeps the Site row. When that Tesla ID comes back there is
            // no membership to match, so reattach the retained row instead of colliding on its key.
            if (!returning) {
                const actor = await client.query('SELECT id FROM "User" WHERE id = $1 FOR NO KEY UPDATE', [userId]);
                if (!actor.rowCount) {
                    await client.query('ROLLBACK');
                    return { kind: 'blocked' };
                }
            }
            const retained = returning ? null : await client.query<{ tesla_hardware_id: string | null; retired: boolean }>(
                'SELECT tesla_hardware_id, legacy_retired_at IS NOT NULL AS retired FROM "Site" WHERE id = $1 FOR UPDATE', [teslaId]);
            if (retained?.rows[0] && !retained.rows[0].retired) {
                if (!await canJoin(teslaId)) {
                    await client.query('ROLLBACK');
                    return { kind: 'blocked' };
                }
                const known = retained.rows[0].tesla_hardware_id;
                if (known && hardwareId && known !== hardwareId) {
                    throw new Error('Retained site belongs to a different Powerwall');
                }
                const members = await client.query('SELECT 1 FROM "SiteMember" WHERE site_id = $1 LIMIT 1', [teslaId]);
                if (members.rowCount) {
                    await client.query('ROLLBACK');
                    return { kind: 'retry' };
                }
                await client.query(`INSERT INTO "SiteMember"
                    (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
                    VALUES ($1, $2, $1, $3)`, [teslaId, userId, fetchedAt]);
                await client.query(`UPDATE "Site" SET user_id = $2, tesla_connection_user_id = $2,
                    tesla_hardware_id = COALESCE(tesla_hardware_id, $3),
                    orphaned_at = NULL WHERE id = $1`, [teslaId, userId, hardwareId]);
                await client.query('COMMIT');
                new SiteRepo().invalidateCache(teslaId);
                logEvent('info', 'site.member.rejoined-retained', { siteId: teslaId,
                    accountId: createHash('sha256').update(userId).digest('hex').slice(0, 16) });
                return { kind: 'joined', siteId: teslaId };
            }

            // Both cases need a separate archive. Only a different account reusing
            // a retired alias needs the discovery cutoff. A reauthorized creator
            // gets the normal Tesla history walk under their new Home membership.
            const retiredAlias = returning ? returning.other_retired_alias : !!retained?.rows[0]?.retired;
            const siteId = returning || retiredAlias ? `setup-${randomUUID()}` : teslaId;
            const inserted = await client.query(`INSERT INTO "Site"
                (id, name, installed, timezone, json, tesla_hardware_id, created_by_user_id, fresh_history_start)
                VALUES ($1, $2, $3, $4, '{}'::jsonb, $5, $6, CASE WHEN $7 THEN clock_timestamp() END) ON CONFLICT (id) DO NOTHING`,
            [siteId, info.site_name || 'Unnamed Site', info.installation_date || new Date(),
                info.installation_time_zone || 'UTC', hardwareId, userId, retiredAlias]);
            if (inserted.rowCount !== 1) {
                await client.query('ROLLBACK');
                return { kind: 'retry' };
            }
            await client.query(`INSERT INTO "SiteMember"
                (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
                VALUES ($1, $2, $4, $3)`, [siteId, userId, fetchedAt, teslaId]);
            await client.query(`UPDATE "Site" SET user_id = $2, tesla_connection_user_id = $2 WHERE id = $1`,
                [siteId, userId]);
            if (hardwareId) {
                // A transferred Powerwall must never reattach to the previous owner's memberless row.
                await client.query(`UPDATE "Site" s
                    SET tesla_hardware_id = NULL,
                        orphaned_at = COALESCE(s.orphaned_at, now())
                    WHERE s.tesla_hardware_id = $1
                      AND s.id <> $2
                      AND NOT EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id)`,
                [hardwareId, siteId]);
            }
            await client.query('COMMIT');
            new SiteRepo().invalidateCache(siteId);
            return { kind: 'fresh', siteId };
        } catch (error) {
            await client.query('ROLLBACK');
            await rememberPausedAlias(client, error, teslaId, hardwareId);
            throw error;
        } finally {
            client.release();
        }
    }
}
