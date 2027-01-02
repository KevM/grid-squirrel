import { pool } from '@/lib/db';
import { startClaimKeySql } from './start-claim-key';

/** How long a start owns its hardware claim before another request may take it. */
export const START_LEASE_MS = 90 * 1000;

// No row means no permission to start. Never cache across requests or live reads.
const startsAllowedSql = 'EXISTS (SELECT 1 FROM "BatterySaverControl" WHERE NOT starts_paused)';

export async function startsAllowed(): Promise<boolean> {
  const { rows } = await pool.query<{ allowed: boolean }>(`SELECT ${startsAllowedSql} AS allowed`);
  return rows[0]?.allowed === true;
}

export async function getStartClaimKey(siteId: string): Promise<string> {
  const { rows } = await pool.query<{ claim_key: string }>(`
    SELECT ${startClaimKeySql()} AS claim_key
    FROM "Site" WHERE id = $1
  `, [siteId]);
  if (!rows[0]) throw new Error('Site not found');
  return rows[0].claim_key;
}

export async function claimStart(key: string, owner: string): Promise<boolean> {
  // Share-lock the claimed site(s) in the same statement as the insert. Account deletion locks
  // those rows FOR UPDATE before it checks for claims, so a claim is either committed before
  // that check (and blocks the deletion) or waits until the deletion has committed.
  const result = await pool.query(`
    WITH site_locks AS (
      SELECT id FROM "Site" WHERE ${startClaimKeySql()} = $1 ORDER BY id FOR SHARE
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
export async function renewStart(key: string, owner: string): Promise<boolean> {
  const result = await pool.query(`
    UPDATE "BatteryHoldStartClaim"
    SET expires_at = clock_timestamp() + $3::int * interval '1 millisecond'
    WHERE claim_key = $1 AND owner = $2::uuid AND expires_at > clock_timestamp()
      AND ${startsAllowedSql}
      -- A different member's home can learn this hardware key during Tesla reads.
      AND NOT EXISTS (
        SELECT 1 FROM "BatteryHold" h JOIN "Site" s ON s.id = h.site_id
        WHERE h.status = 'active' AND ${startClaimKeySql('s')} = $1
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
        WHERE ${startClaimKeySql('candidate')} = $1
          AND (NOT COALESCE(original.tesla_hardware_id ~ '[^[:space:]]', false)
            OR NOT COALESCE(candidate.tesla_hardware_id ~ '[^[:space:]]', false))
      )
  `, [key, owner, START_LEASE_MS]);
  return result.rowCount === 1;
}

export async function releaseStart(key: string, owner: string): Promise<void> {
  await pool.query(`DELETE FROM "BatteryHoldStartClaim"
    WHERE claim_key = $1 AND owner = $2::uuid`, [key, owner]);
}
