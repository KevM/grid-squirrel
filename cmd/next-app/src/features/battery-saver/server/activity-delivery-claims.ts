import type { ApnsEnvironment } from '../domain/activity-registration';
import { installationAccessSql } from '@/lib/installation-access';
import { pool } from '@/lib/db';

// A delivery claim outlives any run (see the delivery service budget), so only a dead worker's rows are re-claimed.
export const DELIVERY_CLAIM_LEASE_SECONDS = 120;

/** One claimed registration and exactly the desired version it must send. */
export interface ClaimedActivity {
  id: number; pushToken: string; apnsEnvironment: ApnsEnvironment;
  version: number; snapshot: unknown; expiresAt: Date; attempts: number;
}

/**
 * Claims up to `limit` due registrations for `owner`, terminal snapshots first.
 * Re-gates the APNs environment and current site access (an ineligible row is
 * skipped and left for expiry), and returns the exact desired version and
 * snapshot to send. SKIP LOCKED plus the lease keeps overlapping workers apart.
 */
export async function claimForDelivery(params: { owner: string; environments: readonly ApnsEnvironment[]; limit: number; leaseSeconds?: number }): Promise<ClaimedActivity[]> {
  if (!params.environments.length || params.limit <= 0) return [];
  const { rows } = await pool.query(`WITH picked AS (
      SELECT a.id FROM "BatteryHoldActivity" a
        JOIN "BatteryHold" h ON h.id = a.hold_id
        JOIN "Site" s ON s.id = h.site_id
        JOIN "User" u ON u.id = a.user_id
      WHERE a.delivery_state = 'pending' AND a.desired_version > a.delivered_version
        AND a.desired_snapshot IS NOT NULL AND a.push_token IS NOT NULL AND a.expires_at > now()
        AND a.apns_environment = ANY($1::text[])
        AND (a.next_attempt_at IS NULL OR a.next_attempt_at <= now())
        AND (a.claim_expires_at IS NULL OR a.claim_expires_at <= now())
        AND u.is_active = true AND (${installationAccessSql()})
      ORDER BY (a.desired_snapshot->>'status' = 'active'), a.next_attempt_at NULLS FIRST, a.id
      LIMIT $2
      FOR UPDATE OF a SKIP LOCKED)
    UPDATE "BatteryHoldActivity" a
    SET claim_owner = $3::uuid, claim_expires_at = now() + make_interval(secs => $4)
    FROM picked WHERE a.id = picked.id
    RETURNING a.id, a.push_token, a.apns_environment, a.desired_version, a.desired_snapshot, a.expires_at, a.attempt_count`,
  [params.environments, params.limit, params.owner, params.leaseSeconds ?? DELIVERY_CLAIM_LEASE_SECONDS]);
  return rows
    .map(r => ({
      id: Number(r.id), pushToken: r.push_token, apnsEnvironment: r.apns_environment as ApnsEnvironment,
      version: Number(r.desired_version), snapshot: r.desired_snapshot, expiresAt: new Date(r.expires_at),
      attempts: Number(r.attempt_count),
    }))
    .sort((a, b) => Number((a.snapshot as { status?: string })?.status === 'active') - Number((b.snapshot as { status?: string })?.status === 'active') || a.id - b.id);
}

/**
 * APNs accepted `version`, sent to `token`, for the claim held by `owner`.
 * Advance-only: a stale or duplicate completion just releases the claim and
 * leaves backoff alone. If the app rotated the token mid-send, the acceptance
 * says nothing about the new token: the claim is released without advancing
 * so the same version goes to the new token next run. A newer desired
 * version stays pending; an accepted end drops the token; ended/disabled
 * never revive. Returns true when the version was acknowledged.
 */
export async function completeDelivery(id: number, owner: string, version: number, token: string): Promise<boolean> {
  const { rows } = await pool.query(`WITH c AS (
      SELECT id, push_token IS NOT DISTINCT FROM $4 AND push_token IS NOT NULL AS sent
      FROM "BatteryHoldActivity"
      WHERE id = $1 AND claim_owner = $2::uuid AND $3 > 0 AND $3 <= desired_version
      FOR UPDATE)
    UPDATE "BatteryHoldActivity" a
    SET delivered_version = CASE WHEN c.sent THEN GREATEST(a.delivered_version, $3) ELSE a.delivered_version END,
        delivery_state = CASE
          WHEN NOT c.sent OR a.delivery_state IN ('ended', 'disabled') OR $3 <= a.delivered_version THEN a.delivery_state
          WHEN a.desired_version > $3 THEN 'pending'
          WHEN a.desired_snapshot->>'status' <> 'active' THEN 'ended'
          ELSE 'current' END,
        push_token = CASE
          WHEN c.sent AND $3 > a.delivered_version AND a.desired_version = $3 AND a.desired_snapshot->>'status' <> 'active' THEN NULL
          ELSE a.push_token END,
        attempt_count = CASE WHEN c.sent AND $3 > a.delivered_version THEN 0 ELSE a.attempt_count END,
        next_attempt_at = CASE WHEN c.sent AND $3 > a.delivered_version THEN NULL ELSE a.next_attempt_at END,
        last_error = CASE WHEN c.sent AND $3 > a.delivered_version THEN NULL ELSE a.last_error END,
        claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
    FROM c WHERE a.id = c.id
    RETURNING c.sent`, [id, owner, version, token]);
  return rows[0]?.sent === true;
}

/**
 * A retryable failure of `version`: counts the attempt, backs off until
 * `retryAt` and records a token-free reason. A newer terminal version that
 * arrived meanwhile keeps its immediate retry.
 */
export async function deferDelivery(id: number, owner: string, version: number, failure: { error: string; retryAt: Date }): Promise<boolean> {
  const result = await pool.query(`UPDATE "BatteryHoldActivity"
    SET attempt_count = attempt_count + 1, last_error = $4,
        next_attempt_at = CASE
          WHEN desired_version > $3 AND desired_snapshot->>'status' <> 'active' THEN NULL ELSE $5::timestamptz END,
        claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
    WHERE id = $1 AND claim_owner = $2::uuid`, [id, owner, version, failure.error, failure.retryAt]);
  return result.rowCount === 1;
}

/**
 * APNs rejected `token` as invalid: disables the registration and clears it.
 * If the app rotated the token meanwhile, only releases the claim so the new
 * token is tried next run. Returns true when the row was disabled.
 */
export async function disableInvalidToken(id: number, owner: string, token: string, reason: string): Promise<boolean> {
  const result = await pool.query(`UPDATE "BatteryHoldActivity"
    SET delivery_state = CASE WHEN push_token = $3 THEN 'disabled' ELSE delivery_state END,
        disabled_reason = CASE WHEN push_token = $3 THEN $4 ELSE disabled_reason END,
        push_token = CASE WHEN push_token = $3 THEN NULL ELSE push_token END,
        claim_owner = NULL, claim_expires_at = NULL, updated_at = now()
    WHERE id = $1 AND claim_owner = $2::uuid
    RETURNING delivery_state`, [id, owner, token, reason]);
  return result.rows[0]?.delivery_state === 'disabled';
}

/**
 * Releases every listed unattempted claim `owner` still holds, in one
 * statement, without counting an attempt or backing off. Returns the number released.
 */
export async function releaseClaims(ids: readonly number[], owner: string): Promise<number> {
  if (!ids.length) return 0;
  const result = await pool.query(`UPDATE "BatteryHoldActivity" SET claim_owner = NULL, claim_expires_at = NULL
    WHERE id = ANY($1::bigint[]) AND claim_owner = $2::uuid`, [ids, owner]);
  return result.rowCount ?? 0;
}
