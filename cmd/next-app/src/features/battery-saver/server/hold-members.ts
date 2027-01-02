import { usableTeslaConnectionSql } from '@/lib/tesla-refresh-outcome';
import { pool } from '@/lib/db';

export async function getRestoreCandidates(holdId: number, preferredUserId?: string): Promise<string[]> {
  const { rows } = await pool.query<{ user_id: string }>(`
    SELECT m.user_id FROM "BatteryHold" h
    JOIN "Site" s ON s.id = h.site_id
    JOIN "SiteMember" m ON m.site_id = s.id
    JOIN "User" u ON u.id = m.user_id
    WHERE h.id = $1 AND ${usableTeslaConnectionSql()}
    ORDER BY (m.access_suspended_at IS NOT NULL), COALESCE(m.commands_denied_at >= now() - interval '7 days', false) ASC,
      CASE WHEN m.user_id = $2 THEN 0
           WHEN m.user_id = h.started_by_user_id THEN 1
           WHEN m.user_id = s.tesla_connection_user_id THEN 2 ELSE 3 END,
      m.joined_at, m.user_id`, [holdId, preferredUserId ?? null]);
  return rows.map(row => row.user_id);
}
export async function markCommandsDenied(siteId: string, userId: string): Promise<void> {
  await pool.query(`UPDATE "SiteMember" SET commands_denied_at = now()
    WHERE site_id = $1 AND user_id = $2`, [siteId, userId]);
}

export async function clearCommandsDenied(siteId: string, userId: string): Promise<void> {
  await pool.query(`UPDATE "SiteMember" SET commands_denied_at = NULL
    WHERE site_id = $1 AND user_id = $2`, [siteId, userId]);
}

/** Retire only an expired hold whose Powerwall has no usable member grant. */
export async function retireUnrestorableHold(id: number): Promise<boolean> {
  const result = await pool.query(`
    UPDATE "BatteryHold" h
    SET status = 'cancelled', restore_reason = 'no_usable_members', restored_at = clock_timestamp()
    WHERE h.id = $1 AND h.status = 'active'
      AND h.safety_expires_at <= clock_timestamp()
      AND (h.processing_expires_at IS NULL OR h.processing_expires_at <= clock_timestamp())
      AND NOT EXISTS (
        SELECT 1 FROM "SiteMember" m JOIN "User" u ON u.id = m.user_id
        WHERE m.site_id = h.site_id AND u.is_active = true
          AND u.refresh_token IS NOT NULL
          AND u.auth_status IS DISTINCT FROM 'revoked'
          AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
          AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
      )
  `, [id]);
  return result.rowCount === 1;
}
