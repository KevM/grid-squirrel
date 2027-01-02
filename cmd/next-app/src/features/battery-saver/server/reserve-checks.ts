import { pool } from '@/lib/db';

export interface RestoreHealth {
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

const obsoleteCheck = `((h.status = 'active' AND h.restore_attempted_at IS NOT NULL) OR ${RESERVE_CHECK_SUPERSEDED})`;

export async function claimReserveChecks(): Promise<ReserveCheck[]> {
  const { rows } = await pool.query<ReserveCheck>(`
    WITH obsolete AS (
      SELECT h.id FROM "BatteryHold" h
      WHERE h.verify_due_at <= now()
        AND ${obsoleteCheck}
      FOR UPDATE OF h SKIP LOCKED
    ), cleared AS (
      UPDATE "BatteryHold" h SET verify_due_at = NULL, verify_owner = NULL
      FROM obsolete WHERE h.id = obsolete.id
    ), due AS (
      SELECT h.id FROM "BatteryHold" h
      WHERE h.verify_due_at <= now()
        AND NOT ${obsoleteCheck}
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

export async function finishReserveCheck(check: ReserveCheck, result: ReserveResult): Promise<boolean> {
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
export async function restoreHealth(): Promise<RestoreHealth> {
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
