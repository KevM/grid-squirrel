import { pool } from '../db';
import { normalizeFleetBaseUrl } from '../tesla-region';
import { siteAuthRestoredSql, siteConnectionUserSql } from '../site-outage-sql';

export async function updateUserStatus(userId: string, authStatus: string, isActive: boolean) {
    await pool.query(
        'UPDATE "User" SET auth_status = $1, is_active = $2, last_checked_at = NOW() WHERE id = $3',
        [authStatus, isActive, userId]
    );
}

/**
 * When the site owner's Tesla access last came back after an outage
 * (`auth_restored_at`, stamped by the `stamp_user_auth_outage` trigger), or null.
 */
export async function getAuthRestoredAtForSite(siteId: string): Promise<Date | null> {
    const { rows } = await pool.query<{ auth_restored_at: Date | null }>(
        `SELECT ${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s
         LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()} WHERE s.id = $1`,
        [siteId]
    );
    return rows[0]?.auth_restored_at ?? null;
}

export async function updateLastChecked(userId: string) {
    await pool.query(
        'UPDATE "User" SET last_checked_at = NOW() WHERE id = $1',
        [userId]
    );
}

/** Record the account's regional Fleet host. Only allowlisted Tesla hosts are stored. */
export async function setFleetApiBaseUrl(userId: string, baseUrl: string): Promise<void> {
    const normalized = normalizeFleetBaseUrl(baseUrl);
    if (!normalized) {
        console.warn('[Accounts] Refusing to store unrecognized Fleet API host for user', userId);
        return;
    }
    await pool.query('UPDATE "User" SET fleet_api_base_url = $1 WHERE id = $2', [normalized, userId]);
}
