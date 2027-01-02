import { pool } from '@/lib/db';
import {
  ACTIVITY_LIFETIME_HOURS, MAX_LIVE_REGISTRATIONS_PER_HOLD, canRegisterActivity,
  type ActivityDeliveryState, type ActivityRegistration, type RegisterResult, type RegistrationHold,
} from '../domain/activity-registration';

const latestHoldSql = `NOT EXISTS (SELECT 1 FROM "BatteryHold" n WHERE n.site_id = h.site_id AND n.id > h.id) AS latest`;

/** `latest` is false once a newer hold exists for the site (a site has at most one active hold). */
export async function getHoldForSite(holdId: number, siteId: string): Promise<RegistrationHold & { id: number } | null> {
  const { rows } = await pool.query(`SELECT h.id, h.status, h.restored_at,
      ${latestHoldSql}
    FROM "BatteryHold" h WHERE h.id = $1 AND h.site_id = $2`, [holdId, siteId]);
  if (!rows.length) return null;
  return { id: Number(rows[0].id), status: rows[0].status, restored_at: rows[0].restored_at ? new Date(rows[0].restored_at) : null, latest: rows[0].latest };
}

/**
 * Idempotent per (user, registration); a repeat rotates the token. Returns the
 * delivery state; 'conflict' when the registration id belongs to another hold
 * or APNs environment; 'limit' when a new registration would exceed
 * MAX_LIVE_REGISTRATIONS_PER_HOLD for this user. A disabled or expired
 * registration stays disabled and loses its token; an ended one keeps none. 'hold_ended' means the
 * hold was superseded or is outside the ended registration window.
 */
export async function register(r: ActivityRegistration): Promise<RegisterResult> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Same site-first lock order as createHold. Recheck in a separate statement
    // after acquiring it, so a replacement committed during the wait is visible.
    await client.query(`SELECT s.id FROM "Site" s JOIN "BatteryHold" h ON h.site_id = s.id
      WHERE h.id = $1 FOR NO KEY UPDATE OF s`, [r.holdId]);
    // Also lock the hold against terminal transitions and serialize its quota.
    const { rows: [hold] } = await client.query<RegistrationHold>(
      `SELECT h.status, h.restored_at,
          ${latestHoldSql}
        FROM "BatteryHold" h WHERE h.id = $1 FOR NO KEY UPDATE OF h`, [r.holdId]);
    if (!hold || !canRegisterActivity(hold)) {
      await client.query('ROLLBACK');
      return 'hold_ended';
    }
    const existing = await client.query(`SELECT 1 FROM "BatteryHoldActivity" WHERE user_id = $1 AND registration_id = $2::uuid`,
      [r.userId, r.registrationId]);
    if (!existing.rows.length) {
      const { rows: [{ live }] } = await client.query(`SELECT count(*)::int AS live FROM "BatteryHoldActivity"
        WHERE user_id = $1 AND hold_id = $2 AND delivery_state <> 'disabled' AND expires_at > now()`, [r.userId, r.holdId]);
      if (live >= MAX_LIVE_REGISTRATIONS_PER_HOLD) {
        await client.query('ROLLBACK');
        return 'limit';
      }
    }
    const { rows } = await client.query(`INSERT INTO "BatteryHoldActivity" AS a
        (hold_id, user_id, registration_id, push_token, apns_environment, expires_at)
      VALUES ($1, $2, $3::uuid, $4, $5, now() + make_interval(hours => $6))
      ON CONFLICT (user_id, registration_id) DO UPDATE
        SET push_token = CASE WHEN a.delivery_state IN ('ended', 'disabled') OR a.expires_at <= now() THEN NULL ELSE EXCLUDED.push_token END,
            delivery_state = CASE WHEN a.expires_at <= now() THEN 'disabled' ELSE a.delivery_state END,
            disabled_reason = CASE WHEN a.delivery_state <> 'disabled' AND a.expires_at <= now() THEN 'expired' ELSE a.disabled_reason END,
            updated_at = now()
        WHERE a.hold_id = EXCLUDED.hold_id AND a.apns_environment = EXCLUDED.apns_environment
      RETURNING delivery_state`,
    [r.holdId, r.userId, r.registrationId, r.pushToken, r.apnsEnvironment, ACTIVITY_LIFETIME_HOURS]);
    await client.query('COMMIT');
    return rows.length ? rows[0].delivery_state as ActivityDeliveryState : 'conflict';
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
