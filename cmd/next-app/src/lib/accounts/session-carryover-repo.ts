import { createHash, randomBytes } from 'node:crypto';
import { pool } from '@/lib/db';

export type CarryoverClaim =
    | { ok: true; userId: string; sessionVersion: number; nonceHash: string; nextPath: string; sessionId: string | null; originalIat: number | null }
    | { ok: false; reason: 'unknown' | 'used' | 'expired' };

/** Hash stored in place of a carry-over code or nonce. */
export function hashCarryoverSecret(secret: string): string {
    return createHash('sha256').update(secret).digest('hex');
}

/** A fresh carry-over code: 32 random bytes, base64url, so 43 characters. */
export function newCarryoverSecret(): string {
    return randomBytes(32).toString('base64url');
}

/**
 * Stores one single-use code valid for 60 seconds and returns the raw code. Also drops rows that
 * expired more than a day ago.
 */
export async function createCarryover(input: {
    userId: string;
    sessionVersion: number;
    nonceHash: string;
    nextPath: string;
    /** The old session's id and original sign-in time (epoch seconds), when it has them. */
    sessionId?: string;
    originalIat?: number;
}): Promise<string> {
    await pool.query(`DELETE FROM "SessionCarryover" WHERE expires_at < now() - interval '1 day'`);
    const code = newCarryoverSecret();
    await pool.query(
        `INSERT INTO "SessionCarryover" (code_hash, nonce_hash, user_id, session_version, next_path, session_id, original_iat, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, now() + interval '60 seconds')`,
        [hashCarryoverSecret(code), input.nonceHash, input.userId, input.sessionVersion, input.nextPath,
            input.sessionId ?? null, input.originalIat ?? null],
    );
    return code;
}

/**
 * Consumes a code in one conditional UPDATE, so two racing claims cannot both win. When nothing
 * was consumed, a second read says whether the code was used, expired or never issued.
 */
export async function claimCarryover(code: string): Promise<CarryoverClaim> {
    const codeHash = hashCarryoverSecret(code);
    const claimed = await pool.query<{ user_id: string; session_version: number; nonce_hash: string; next_path: string;
        session_id: string | null; original_iat: string | number | null }>(
        `UPDATE "SessionCarryover" SET consumed_at = now()
         WHERE code_hash = $1 AND consumed_at IS NULL AND expires_at > now()
         RETURNING user_id, session_version, nonce_hash, next_path, session_id, original_iat`,
        [codeHash],
    );
    const row = claimed.rows[0];
    if (row) {
        return {
            ok: true,
            userId: row.user_id,
            sessionVersion: row.session_version,
            nonceHash: row.nonce_hash,
            nextPath: row.next_path,
            sessionId: row.session_id,
            originalIat: row.original_iat === null ? null : Number(row.original_iat),
        };
    }

    const state = await pool.query<{ consumed_at: Date | null }>(
        `SELECT consumed_at, expires_at FROM "SessionCarryover" WHERE code_hash = $1`,
        [codeHash],
    );
    const current = state.rows[0];
    if (!current) return { ok: false, reason: 'unknown' };
    if (current.consumed_at) return { ok: false, reason: 'used' };
    return { ok: false, reason: 'expired' };
}
