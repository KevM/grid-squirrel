import { pool } from '@/lib/db';

// Disabled or expired rows are deleted after this, so the table stays small.
export const ACTIVITY_RETENTION_HOURS = 24;

const iso = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;
// Projection of the authoritative hold row; the APNs sender maps it to the content state.
const SNAPSHOT = `jsonb_build_object(
  'hold_id', h.id, 'status', h.status, 'mode', h.mode,
  'original_reserve', h.original_reserve, 'target_reserve', h.target_reserve,
  'created_at', ${iso('h.created_at')}, 'safety_expires_at', ${iso('h.safety_expires_at')},
  'restored_at', ${iso('h.restored_at')}, 'restore_reason', h.restore_reason,
  'cancelled_observed_reserve', h.cancelled_observed_reserve, 'monitoring', h.monitoring)`;

/**
 * Copies the authoritative hold state into each live registration's desired
 * snapshot (all holds when holdId is omitted, including ones no longer active).
 * Monotonic: a terminal snapshot is never replaced, and an older monitoring
 * check never replaces a newer one. A terminal snapshot clears any retry
 * backoff so the end is sent on the next delivery run. Returns the number of rows advanced.
 */
export async function syncDesired(holdId?: number): Promise<number> {
  const result = await pool.query(`UPDATE "BatteryHoldActivity" a
    SET desired_snapshot = l.snapshot, desired_version = a.desired_version + 1,
        delivery_state = 'pending', updated_at = now(),
        next_attempt_at = CASE WHEN l.snapshot->>'status' <> 'active' THEN NULL ELSE a.next_attempt_at END
    FROM (SELECT a2.id, ${SNAPSHOT} AS snapshot
          FROM "BatteryHoldActivity" a2 JOIN "BatteryHold" h ON h.id = a2.hold_id
          WHERE ($1::bigint IS NULL OR a2.hold_id = $1)
            AND a2.delivery_state IN ('pending', 'current') AND a2.expires_at > now()) l
    WHERE a.id = l.id
      AND a.delivery_state IN ('pending', 'current') AND a.expires_at > now()
      AND a.desired_snapshot IS DISTINCT FROM l.snapshot
      AND COALESCE(a.desired_snapshot->>'status', 'active') = 'active'
      AND (l.snapshot->>'status' <> 'active' OR a.desired_snapshot IS NULL
           OR COALESCE(l.snapshot->'monitoring'->>'checked_at', '')
              >= COALESCE(a.desired_snapshot->'monitoring'->>'checked_at', ''))`,
  [holdId ?? null]);
  return result.rowCount ?? 0;
}

/** Disables registrations past their display lifetime and clears their tokens. */
export async function expireStale(): Promise<number> {
  const result = await pool.query(`UPDATE "BatteryHoldActivity"
    SET delivery_state = 'disabled', disabled_reason = 'expired', push_token = NULL, updated_at = now()
    WHERE delivery_state <> 'disabled' AND expires_at <= now()`);
  return result.rowCount ?? 0;
}

/** Deletes rows disabled or expired longer than the retention window. */
export async function pruneRetired(): Promise<number> {
  const result = await pool.query(`DELETE FROM "BatteryHoldActivity"
    WHERE expires_at <= now() - make_interval(hours => $1)
       OR (delivery_state = 'disabled' AND updated_at <= now() - make_interval(hours => $1))`, [ACTIVITY_RETENTION_HOURS]);
  return result.rowCount ?? 0;
}
