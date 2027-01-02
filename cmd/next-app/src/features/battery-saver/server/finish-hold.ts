import type { RestoreReason } from '../domain/restore-policy';
import { pool } from '@/lib/db';

type Outcome = { status: 'restored'; reason: RestoreReason }
  | { status: 'cancelled'; reason: 'reserve_changed'; observedReserve: number };

async function finishHold(id: number, outcome: Outcome, owner?: string): Promise<boolean> {
  const cancelled = outcome.status === 'cancelled';
  const values = cancelled ? [id, outcome.reason, outcome.observedReserve] : [id, outcome.reason];
  const ownerParam = cancelled ? '$4' : '$3';
  const update = cancelled
    ? "status = 'cancelled', cancelled_observed_reserve = $3"
    : "status = 'restored'";
  const result = await pool.query(`
    UPDATE "BatteryHold"
    SET ${update}, restore_reason = $2, restored_at = now()
    WHERE id = $1 AND status = 'active'
      AND (${ownerParam}::uuid IS NULL OR (processing_owner = ${ownerParam}::uuid AND processing_expires_at > clock_timestamp()))
  `, [...values, owner ?? null]);
  return result.rowCount === 1;
}

export function markRestored(id: number, reason: RestoreReason, owner?: string) {
  return finishHold(id, { status: 'restored', reason }, owner);
}

export function markCancelled(id: number, reason: 'reserve_changed', observedReserve: number, owner?: string) {
  return finishHold(id, { status: 'cancelled', reason, observedReserve }, owner);
}
