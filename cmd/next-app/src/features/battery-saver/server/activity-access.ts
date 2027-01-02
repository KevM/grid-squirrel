import { pool } from '@/lib/db';
import { installationAccessSql } from '@/lib/installation-access';

/** Current DB access, not the possibly stale session claim. */
export async function userCanAccessSite(userId: string, siteId: string): Promise<boolean> {
  const { rows } = await pool.query(`SELECT 1 FROM "User" u JOIN "Site" s ON s.id = $2
    WHERE u.id = $1 AND u.is_active = true
      AND (${installationAccessSql()})`, [userId, siteId]);
  return rows.length === 1;
}

export async function remove(userId: string, siteId: string, registrationId: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM "BatteryHoldActivity" a USING "BatteryHold" h
    WHERE a.hold_id = h.id AND h.site_id = $2 AND a.user_id = $1 AND a.registration_id = $3::uuid`,
  [userId, siteId, registrationId]);
  return result.rowCount === 1;
}
