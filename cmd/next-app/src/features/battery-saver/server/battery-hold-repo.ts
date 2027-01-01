import { pool } from '@/lib/db';
import type { BatteryHoldMonitoring } from '@/features/battery-saver/domain/battery-hold-monitoring';
import { BatteryHold } from '@/lib/db';

function mapRow(row: {
  started_by_user_id?: string | null;
  monitoring?: BatteryHoldMonitoring | null;
  restore_attempted_at?: Date | string | null;
  id: number; site_id: string | number; status: string; mode: string | null;
  original_reserve: number; target_reserve: number;
  parked_soc: number | string; baseline_load_w: number | string;
  restore_reason: string | null; created_at: string | Date;
  restored_at: string | Date | null; safety_expires_at: string | Date;
  acknowledged_at: string | Date | null;
  cancelled_observed_reserve: number | string | null;
}): BatteryHold {
  return {
    started_by_user_id: row.started_by_user_id ?? null,
    monitoring: row.monitoring ?? null,
    restore_attempted_at: row.restore_attempted_at ? new Date(row.restore_attempted_at) : null,
    id: Number(row.id),
    site_id: row.site_id.toString(),
    status: row.status as BatteryHold['status'],
    mode: (row.mode ?? 'auto') as BatteryHold['mode'],
    original_reserve: Number(row.original_reserve),
    target_reserve: Number(row.target_reserve),
    parked_soc: Number(row.parked_soc),
    baseline_load_w: Number(row.baseline_load_w),
    restore_reason: row.restore_reason as BatteryHold['restore_reason'],
    created_at: new Date(row.created_at),
    restored_at: row.restored_at === null ? null : new Date(row.restored_at),
    safety_expires_at: new Date(row.safety_expires_at),
    acknowledged_at: row.acknowledged_at == null ? null : new Date(row.acknowledged_at),
    cancelled_observed_reserve: row.cancelled_observed_reserve === null || row.cancelled_observed_reserve === undefined ? null : Number(row.cancelled_observed_reserve),
  };
}

/** How long a start owns its hardware claim before another request may take it. */
export const START_LEASE_MS = 90 * 1000;

// No row means no permission to start. Never cache across requests or live reads.
const startsAllowedSql = 'EXISTS (SELECT 1 FROM "BatterySaverControl" WHERE NOT starts_paused)';

interface RestoreHealth {
  expired: number;
  stale: number;
  uncertain: number;
  verificationLate: number;
}

export interface ReserveCheck {
  id: string;
  site_id: string;
  status: 'active' | 'restored';
  expected: number;
  owner: string;
  attempt: number;
}

export type ReserveResult = 'confirmed' | 'mismatch' | 'unavailable' | 'invalid';

// A replacement can be on another site row representing the same Powerwall.
export const RESERVE_CHECK_SUPERSEDED = `EXISTS (
  SELECT 1 FROM "BatteryHold" newer
  JOIN "Site" n ON n.id = newer.site_id JOIN "Site" s ON s.id = h.site_id
  WHERE newer.id > h.id AND (n.id = s.id OR n.tesla_hardware_id = s.tesla_hardware_id)
)`;

export class BatteryHoldRepo {
  async claimReserveChecks(): Promise<ReserveCheck[]> {
    const { rows } = await pool.query<ReserveCheck>(`
      WITH obsolete AS (
        SELECT h.id FROM "BatteryHold" h
        WHERE h.verify_due_at <= now()
          AND ((h.status = 'active' AND h.restore_attempted_at IS NOT NULL) OR ${RESERVE_CHECK_SUPERSEDED})
        FOR UPDATE OF h SKIP LOCKED
      ), cleared AS (
        UPDATE "BatteryHold" h SET verify_due_at = NULL, verify_owner = NULL
        FROM obsolete WHERE h.id = obsolete.id
      ), due AS (
        SELECT h.id FROM "BatteryHold" h
        WHERE h.verify_due_at <= now()
          AND NOT ((h.status = 'active' AND h.restore_attempted_at IS NOT NULL) OR ${RESERVE_CHECK_SUPERSEDED})
        ORDER BY h.verify_due_at, h.id
        LIMIT 3 FOR UPDATE OF h SKIP LOCKED
      )
      UPDATE "BatteryHold" h SET
        verify_due_at = now() + interval '1 minute',
        verify_owner = gen_random_uuid()
      FROM due WHERE h.id = due.id
      RETURNING h.id::text, h.site_id, h.status, h.verify_owner AS owner,
        h.verify_attempts + 1 AS attempt,
        CASE WHEN h.status = 'active' THEN h.target_reserve ELSE h.original_reserve END AS expected
    `);
    return rows;
  }

  async finishReserveCheck(check: ReserveCheck, result: ReserveResult): Promise<boolean> {
    const saved = await pool.query(`
      UPDATE "BatteryHold" h SET verify_owner = NULL, verify_result = $3,
        verify_attempts = verify_attempts + 1,
        verify_due_at = CASE WHEN $3 <> 'confirmed' AND verify_attempts < 2
          THEN now() + interval '4 minutes' END
      WHERE h.id = $1 AND verify_owner = $2::uuid AND NOT ${RESERVE_CHECK_SUPERSEDED}
        AND (h.status = 'restored' OR h.restore_attempted_at IS NULL)
    `, [check.id, check.owner, result]);
    return saved.rowCount === 1;
  }

  /** Read-only snapshot independent of the restore scheduler. Counts may overlap. */
  async restoreHealth(): Promise<RestoreHealth> {
    const { rows } = await pool.query<RestoreHealth>(`
      SELECT
        count(*) FILTER (WHERE safety_expires_at <= now() - interval '10 minutes')::int AS expired,
        count(*) FILTER (WHERE COALESCE((monitoring->>'checked_at')::timestamptz, created_at)
          <= now() - interval '15 minutes')::int AS stale,
        count(*) FILTER (WHERE restore_attempted_at <= now() - interval '10 minutes')::int AS uncertain,
        (SELECT count(*)::int FROM "BatteryHold"
         WHERE verify_due_at <= now() - interval '10 minutes') AS "verificationLate"
      FROM "BatteryHold" WHERE status = 'active'
    `);
    return rows[0];
  }

  async startsAllowed(): Promise<boolean> {
    const { rows } = await pool.query<{ allowed: boolean }>(`SELECT ${startsAllowedSql} AS allowed`);
    return rows[0]?.allowed === true;
  }

  async getRestoreCandidates(holdId: number, preferredUserId?: string): Promise<string[]> {
    const { rows } = await pool.query<{ user_id: string }>(`
      SELECT m.user_id FROM "BatteryHold" h
      JOIN "Site" s ON s.id = h.site_id
      JOIN "SiteMember" m ON m.site_id = s.id
      JOIN "User" u ON u.id = m.user_id
      WHERE h.id = $1 AND u.is_active = true AND NULLIF(u.refresh_token, '') IS NOT NULL
        AND u.auth_status IS DISTINCT FROM 'revoked'
        AND u.tesla_refresh_state IS DISTINCT FROM 'uncertain'
        AND u.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'
      ORDER BY (m.access_suspended_at IS NOT NULL), COALESCE(m.commands_denied_at >= now() - interval '7 days', false) ASC,
        CASE WHEN m.user_id = $2 THEN 0
             WHEN m.user_id = h.started_by_user_id THEN 1
             WHEN m.user_id = s.tesla_connection_user_id THEN 2 ELSE 3 END,
        m.joined_at, m.user_id`, [holdId, preferredUserId ?? null]);
    return rows.map(row => row.user_id);
  }
  async markCommandsDenied(siteId: string, userId: string): Promise<void> {
    await pool.query(`UPDATE "SiteMember" SET commands_denied_at = now()
      WHERE site_id = $1 AND user_id = $2`, [siteId, userId]);
  }

  async clearCommandsDenied(siteId: string, userId: string): Promise<void> {
    await pool.query(`UPDATE "SiteMember" SET commands_denied_at = NULL
      WHERE site_id = $1 AND user_id = $2`, [siteId, userId]);
  }
  async getStartClaimKey(siteId: string): Promise<string> {
    const { rows } = await pool.query<{ claim_key: string }>(`
      SELECT COALESCE(tesla_hardware_id, 'site:' || id) AS claim_key
      FROM "Site" WHERE id = $1
    `, [siteId]);
    if (!rows[0]) throw new Error('Site not found');
    return rows[0].claim_key;
  }

  async claimStart(key: string, owner: string): Promise<boolean> {
    // Share-lock the claimed site(s) in the same statement as the insert. Account deletion locks
    // those rows FOR UPDATE before it checks for claims, so a claim is either committed before
    // that check (and blocks the deletion) or waits until the deletion has committed.
    const result = await pool.query(`
      WITH site_locks AS (
        SELECT id FROM "Site" WHERE COALESCE(tesla_hardware_id, 'site:' || id) = $1 ORDER BY id FOR SHARE
      )
      INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at)
      SELECT $1, $2::uuid, clock_timestamp() + $3::int * interval '1 millisecond'
      FROM (SELECT count(*) AS n FROM site_locks) AS locked
      WHERE locked.n > 0 -- discovery may have replaced the fallback key before we acquired the lock
      ON CONFLICT (claim_key) DO UPDATE
      SET owner = EXCLUDED.owner, expires_at = EXCLUDED.expires_at
      WHERE "BatteryHoldStartClaim".expires_at <= clock_timestamp()
    `, [key, owner, START_LEASE_MS]);
    return result.rowCount === 1;
  }

  /** Authorize dispatch and renew the live lease in the same statement. */
  async renewStart(key: string, owner: string): Promise<boolean> {
    const result = await pool.query(`
      UPDATE "BatteryHoldStartClaim"
      SET expires_at = clock_timestamp() + $3::int * interval '1 millisecond'
      WHERE claim_key = $1 AND owner = $2::uuid AND expires_at > clock_timestamp()
        AND ${startsAllowedSql}
        -- A different member's home can learn this hardware key during Tesla reads.
        AND NOT EXISTS (
          SELECT 1 FROM "BatteryHold" h JOIN "Site" s ON s.id = h.site_id
          WHERE h.status = 'active' AND COALESCE(s.tesla_hardware_id, 'site:' || s.id) = $1
        )
        -- A suspended home and a listed replacement can have different claim keys
        -- until both hardware IDs are known. Never start over an unresolved hold.
        AND NOT EXISTS (
          SELECT 1 FROM "Site" candidate
          JOIN "SiteMember" listed ON listed.site_id = candidate.id
          JOIN "SiteMember" previous ON previous.user_id = listed.user_id
            AND previous.site_id <> candidate.id AND previous.access_suspended_at IS NOT NULL
          JOIN "Site" original ON original.id = previous.site_id
          JOIN "BatteryHold" h ON h.site_id = original.id AND h.status = 'active'
          WHERE COALESCE(candidate.tesla_hardware_id, 'site:' || candidate.id) = $1
            AND (NOT COALESCE(original.tesla_hardware_id ~ '[^[:space:]]', false)
              OR NOT COALESCE(candidate.tesla_hardware_id ~ '[^[:space:]]', false))
        )
    `, [key, owner, START_LEASE_MS]);
    return result.rowCount === 1;
  }

  async releaseStart(key: string, owner: string): Promise<void> {
    await pool.query(`DELETE FROM "BatteryHoldStartClaim"
      WHERE claim_key = $1 AND owner = $2::uuid`, [key, owner]);
  }

  async getActiveHoldForClaim(key: string): Promise<BatteryHold | null> {
    const { rows } = await pool.query(`
      SELECT h.* FROM "BatteryHold" h
      JOIN "Site" s ON s.id = h.site_id
      WHERE COALESCE(s.tesla_hardware_id, 'site:' || s.id) = $1
        AND h.status = 'active'
      ORDER BY h.created_at DESC LIMIT 1
    `, [key]);
    return rows.length ? mapRow(rows[0]) : null;
  }

  async getLatestRestoredHoldForClaim(key: string): Promise<BatteryHold | null> {
    const { rows } = await pool.query(`
      SELECT h.* FROM "BatteryHold" h
      JOIN "Site" s ON s.id = h.site_id
      WHERE COALESCE(s.tesla_hardware_id, 'site:' || s.id) = $1
        AND h.status = 'restored' AND h.restored_at IS NOT NULL
      ORDER BY h.restored_at DESC, h.id DESC LIMIT 1
    `, [key]);
    return rows.length ? mapRow(rows[0]) : null;
  }

  /** Retire only an expired hold whose Powerwall has no usable member grant. */
  async retireUnrestorableHold(id: number): Promise<boolean> {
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

  async clearRestoreAttempt(id: number, owner: string): Promise<boolean> {
    const result = await pool.query(`UPDATE "BatteryHold" SET restore_attempted_at = NULL, restore_reason = NULL
      WHERE id = $1 AND status = 'active' AND processing_owner = $2::uuid
        AND processing_expires_at > clock_timestamp()`, [id, owner]);
    return result.rowCount === 1;
  }

  async claimHold(id: number, owner: string): Promise<boolean> {
    const result = await pool.query(`UPDATE "BatteryHold"
      SET processing_owner = $2::uuid, processing_expires_at = clock_timestamp() + interval '120 seconds'
      WHERE id = $1 AND status = 'active'
        AND (processing_expires_at IS NULL OR processing_expires_at <= clock_timestamp())`, [id, owner]);
    return result.rowCount === 1;
  }

  async releaseHold(id: number, owner: string): Promise<void> {
    await pool.query(`UPDATE "BatteryHold" SET processing_owner = NULL, processing_expires_at = NULL
      WHERE id = $1 AND processing_owner = $2::uuid`, [id, owner]);
  }

  async ownsHold(id: number, owner: string): Promise<boolean> {
    const result = await pool.query(`SELECT id FROM "BatteryHold" WHERE id = $1 AND status = 'active'
      AND processing_owner = $2::uuid AND processing_expires_at > clock_timestamp()`, [id, owner]);
    return result.rows.length === 1;
  }

  async recordRestoreAttempt(id: number, owner: string, reason: 'load_ended' | 'no_load_detected' | 'manual' | 'safety_timeout' | 'timer_elapsed'): Promise<boolean> {
    const result = await pool.query(`UPDATE "BatteryHold" SET restore_attempted_at = clock_timestamp(), restore_reason = $3
      WHERE id = $1 AND status = 'active' AND processing_owner = $2::uuid
        AND processing_expires_at > clock_timestamp()
        AND (restore_attempted_at IS NULL OR restore_attempted_at <= clock_timestamp() - interval '15 minutes')`, [id, owner, reason]);
    return result.rowCount === 1;
  }

  async getActiveHold(siteId: string): Promise<BatteryHold | null> {
    const { rows } = await pool.query(`
      SELECT * FROM "BatteryHold"
      WHERE site_id = $1 AND status = 'active'
      ORDER BY created_at DESC
      LIMIT 1
    `, [siteId]);
    return rows.length ? mapRow(rows[0]) : null;
  }

  async getLatestRestoredHold(siteId: string): Promise<BatteryHold | null> {
    const { rows } = await pool.query(`
      SELECT * FROM "BatteryHold"
      WHERE site_id = $1 AND status = 'restored' AND restored_at IS NOT NULL
      ORDER BY restored_at DESC, id DESC
      LIMIT 1
    `, [siteId]);
    return rows.length ? mapRow(rows[0]) : null;
  }

  async getAllActiveHolds(): Promise<BatteryHold[]> {
    const { rows } = await pool.query(`
      SELECT * FROM "BatteryHold" WHERE status = 'active' ORDER BY created_at ASC
    `);
    return rows.map(mapRow);
  }

  async createHold(params: {
    siteId: string; originalReserve: number; targetReserve: number;
    parkedSoc: number; baselineLoadW: number; safetyExpiresAt: Date;
    mode?: 'auto' | 'timer';
    startedByUserId?: string;
  }): Promise<BatteryHold> {
    // Share the activity registration lock, before allocating/inserting a new
    // hold. The CTE keeps the site lock until this statement commits.
    const { rows } = await pool.query(`
      WITH locked_site AS (
        SELECT id FROM "Site" WHERE id = $1 FOR NO KEY UPDATE
      )
      INSERT INTO "BatteryHold"
        (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at, mode, started_by_user_id)
      SELECT id, $2, $3, $4, $5, $6, $7, $8 FROM locked_site
      RETURNING *
    `, [
      params.siteId, params.originalReserve, params.targetReserve,
      params.parkedSoc, params.baselineLoadW, params.safetyExpiresAt,
      params.mode ?? 'auto', params.startedByUserId ?? null,
    ]);
    return mapRow(rows[0]);
  }

  async recordMonitoring(id: number, monitoring: BatteryHoldMonitoring): Promise<void> {
    await pool.query(`UPDATE "BatteryHold" SET monitoring = $2::jsonb
      WHERE id = $1 AND status = 'active'
        AND (monitoring IS NULL OR monitoring->>'checked_at' <= $3)`,
    [id, JSON.stringify(monitoring), monitoring.checked_at]);
  }

  async markRestored(id: number, reason: 'load_ended' | 'no_load_detected' | 'manual' | 'safety_timeout' | 'timer_elapsed', owner?: string): Promise<boolean> {
    const result = await pool.query(`
      UPDATE "BatteryHold"
      SET status = 'restored', restore_reason = $2, restored_at = now()
      WHERE id = $1 AND status = 'active'
        AND ($3::uuid IS NULL OR (processing_owner = $3::uuid AND processing_expires_at > clock_timestamp()))
    `, [id, reason, owner ?? null]);
    return result.rowCount === 1;
  }

  async markCancelled(id: number, reason: 'reserve_changed', observedReserve: number, owner?: string): Promise<boolean> {
    const result = await pool.query(`
      UPDATE "BatteryHold"
      SET status = 'cancelled', restore_reason = $2, restored_at = now(), cancelled_observed_reserve = $3
      WHERE id = $1 AND status = 'active'
        AND ($4::uuid IS NULL OR (processing_owner = $4::uuid AND processing_expires_at > clock_timestamp()))
    `, [id, reason, observedReserve, owner ?? null]);
    return result.rowCount === 1;
  }

  async getLatestCancelledUnacked(siteId: string): Promise<BatteryHold | null> {
    const { rows } = await pool.query(`
      SELECT * FROM "BatteryHold"
      WHERE site_id = $1 AND status = 'cancelled'
        AND restore_reason = 'reserve_changed' AND acknowledged_at IS NULL
      ORDER BY restored_at DESC NULLS LAST, created_at DESC
      LIMIT 1
    `, [siteId]);
    return rows.length ? mapRow(rows[0]) : null;
  }

  async acknowledge(id: number): Promise<void> {
    await pool.query(`UPDATE "BatteryHold" SET acknowledged_at = now() WHERE id = $1`, [id]);
  }
}
