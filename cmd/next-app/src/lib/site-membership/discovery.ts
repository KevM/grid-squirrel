import { learnPausedIdentity, LISTED_HOLD_REPLACEMENT, LISTED_PAUSED_HARDWARE, PAUSED_LOCAL_IDS, PAUSED_SITE_IDS, rememberPausedAlias } from '../history-archive/paused-alias';
import { pool } from '../db';

interface LoginMembership {
    site_id: string;
    tesla_energy_site_id: string;
    paused: boolean;
    listed_alias: boolean;
    held_replacement: boolean;
    missing_hardware: boolean;
    suspended: boolean;
}

export async function isPendingErasureId(teslaId: string, hardwareId: string | null = null): Promise<boolean> {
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

export async function membersForUser(userId: string, listedIds: string[] = []): Promise<LoginMembership[]> {
    const { rows } = await pool.query<LoginMembership>(
        `SELECT m.site_id, m.tesla_energy_site_id, m.site_id IN (${PAUSED_SITE_IDS}) AS paused,
                ${LISTED_PAUSED_HARDWARE} AS listed_alias, m.access_suspended_at IS NOT NULL AS suspended,
                ${LISTED_HOLD_REPLACEMENT} AS held_replacement,
                NOT COALESCE(s.tesla_hardware_id ~ '[^[:space:]]', false) AS missing_hardware
         FROM "SiteMember" m JOIN "Site" s ON s.id = m.site_id WHERE m.user_id = $1`, [userId, listedIds]);
    return rows;
}

/** Never replace hardware or apply a late response to a remapped membership. */
export async function recordMissingHardware(siteId: string, userId: string, teslaId: string, hardwareId: string) {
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

export async function markChecked(userId: string, fetchedAt: Date): Promise<void> {
    await pool.query(`UPDATE "User" SET memberships_checked_at = GREATEST(
        COALESCE(memberships_checked_at, '-infinity'::timestamptz), $2::timestamptz)
        WHERE id = $1`, [userId, fetchedAt]);
}
