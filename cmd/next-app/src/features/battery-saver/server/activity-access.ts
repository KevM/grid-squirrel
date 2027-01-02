import { mappedHomeGuard } from '@/lib/home-membership-access';
import { PAUSED_SITE_IDS } from '@/lib/history-archive/paused-alias';
import { pool } from '@/lib/db';
import { siteMembershipEnabled } from '@/lib/site-membership-flag';

export function siteAccessPredicate(): string {
  const access = siteMembershipEnabled()
    ? `EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = u.id
        AND m.access_suspended_at IS NULL ${mappedHomeGuard('m')})`
    : 's.user_id = u.id AND NOT EXISTS (SELECT 1 FROM "SiteMember" blocked WHERE blocked.site_id = s.id AND blocked.user_id = u.id AND blocked.access_suspended_at IS NOT NULL)';
  return `(${access}) AND s.id NOT IN (${PAUSED_SITE_IDS})`;
}

/** Current DB access, not the possibly stale session claim. */
export async function userCanAccessSite(userId: string, siteId: string): Promise<boolean> {
  const { rows } = await pool.query(`SELECT 1 FROM "User" u JOIN "Site" s ON s.id = $2
    WHERE u.id = $1 AND u.is_active = true
      AND (${siteAccessPredicate()})`, [userId, siteId]);
  return rows.length === 1;
}

export async function remove(userId: string, siteId: string, registrationId: string): Promise<boolean> {
  const result = await pool.query(`DELETE FROM "BatteryHoldActivity" a USING "BatteryHold" h
    WHERE a.hold_id = h.id AND h.site_id = $2 AND a.user_id = $1 AND a.registration_id = $3::uuid`,
  [userId, siteId, registrationId]);
  return result.rowCount === 1;
}
