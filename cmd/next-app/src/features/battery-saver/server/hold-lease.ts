import { RESTORE_RETRY_MINUTES, type RestoreReason } from '../domain/restore-policy';
import { pool } from '@/lib/db';

export async function clearRestoreAttempt(id: number, owner: string): Promise<boolean> {
  const result = await pool.query(`UPDATE "BatteryHold" SET restore_attempted_at = NULL, restore_reason = NULL
    WHERE id = $1 AND status = 'active' AND processing_owner = $2::uuid
      AND processing_expires_at > clock_timestamp()`, [id, owner]);
  return result.rowCount === 1;
}

export async function claimHold(id: number, owner: string): Promise<boolean> {
  const result = await pool.query(`UPDATE "BatteryHold"
    SET processing_owner = $2::uuid, processing_expires_at = clock_timestamp() + interval '120 seconds'
    WHERE id = $1 AND status = 'active'
      AND (processing_expires_at IS NULL OR processing_expires_at <= clock_timestamp())`, [id, owner]);
  return result.rowCount === 1;
}

export async function releaseHold(id: number, owner: string): Promise<void> {
  await pool.query(`UPDATE "BatteryHold" SET processing_owner = NULL, processing_expires_at = NULL
    WHERE id = $1 AND processing_owner = $2::uuid`, [id, owner]);
}

export async function ownsHold(id: number, owner: string): Promise<boolean> {
  const result = await pool.query(`SELECT id FROM "BatteryHold" WHERE id = $1 AND status = 'active'
    AND processing_owner = $2::uuid AND processing_expires_at > clock_timestamp()`, [id, owner]);
  return result.rows.length === 1;
}

export async function recordRestoreAttempt(id: number, owner: string, reason: RestoreReason): Promise<boolean> {
  const result = await pool.query(`UPDATE "BatteryHold" SET restore_attempted_at = clock_timestamp(), restore_reason = $3
    WHERE id = $1 AND status = 'active' AND processing_owner = $2::uuid
      AND processing_expires_at > clock_timestamp()
      AND (restore_attempted_at IS NULL OR restore_attempted_at <= clock_timestamp() - interval '${RESTORE_RETRY_MINUTES} minutes')`, [id, owner, reason]);
  return result.rowCount === 1;
}
