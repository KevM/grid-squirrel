import { randomUUID } from 'node:crypto';
import { pool } from '@/lib/db';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { generateChallengeSecrets, hashChallengeSecret } from './email-challenge-secrets';

export type ChallengePurpose = 'sign_in' | 'email_change';

export type ConsumeResult =
    | { ok: true; purpose: ChallengePurpose; email: string; userId: string | null }
    | { ok: false; reason: 'unknown' | 'expired' | 'used' | 'bad_secret' | 'too_many_attempts' };

export type ChallengeProof = { kind: 'link' | 'code'; secret: string };

const MAX_FAILED_CODE_ATTEMPTS = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Column holding each proof's hash. Fixed here so no caller-supplied text reaches SQL. */
const HASH_COLUMN = { link: 'link_hash', code: 'code_hash' } as const;

/**
 * Starts one challenge: a link and a code for the same email, valid 15 minutes. Also drops
 * challenges that expired more than a day ago and rate-limit windows that ended more than a day ago.
 */
export async function createEmailChallenge(input: { purpose: ChallengePurpose; email: string; userId?: string }): Promise<{
    challengeId: string;
    linkToken: string;
    code: string;
    expiresAt: Date;
}> {
    await pool.query(`DELETE FROM "EmailChallenge" WHERE expires_at < now() - interval '1 day'`);
    await pool.query(`DELETE FROM "AuthRateLimit" WHERE window_start < now() - interval '1 day'`);

    // The id is chosen here, not by the database, because the hashes are keyed by it.
    const challengeId = randomUUID();
    const { linkToken, code } = generateChallengeSecrets();
    const result = await pool.query<{ expires_at: Date }>(
        `INSERT INTO "EmailChallenge" (id, purpose, email, user_id, link_hash, code_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, now() + interval '15 minutes')
         RETURNING expires_at`,
        [
            challengeId,
            input.purpose,
            normalizeEmailAddress(input.email),
            input.userId ?? null,
            hashChallengeSecret(challengeId, linkToken),
            hashChallengeSecret(challengeId, code),
        ],
    );
    return { challengeId, linkToken, code, expiresAt: result.rows[0].expires_at };
}

/**
 * Consumes a challenge with either its link or its code. One conditional UPDATE does the work,
 * so two racing callers cannot both win. When it matches nothing, a second read says why.
 */
export async function consumeEmailChallenge(challengeId: string, proof: ChallengeProof): Promise<ConsumeResult> {
    if (!UUID_PATTERN.test(challengeId)) return { ok: false, reason: 'unknown' };
    const column = HASH_COLUMN[proof.kind];
    const won = await pool.query<{ purpose: ChallengePurpose; email: string; user_id: string | null }>(
        `UPDATE "EmailChallenge" SET consumed_at = now()
         WHERE id = $1 AND consumed_at IS NULL AND expires_at > now()
           AND failed_attempts < $2 AND ${column} = $3
         RETURNING purpose, email, user_id`,
        [challengeId, MAX_FAILED_CODE_ATTEMPTS, hashChallengeSecret(challengeId, proof.secret)],
    );
    const row = won.rows[0];
    if (row) return { ok: true, purpose: row.purpose, email: row.email, userId: row.user_id };

    const state = await pool.query<{ consumed_at: Date | null; live: boolean; failed_attempts: number }>(
        `SELECT consumed_at, expires_at > now() AS live, failed_attempts
         FROM "EmailChallenge" WHERE id = $1`,
        [challengeId],
    );
    const current = state.rows[0];
    if (!current) return { ok: false, reason: 'unknown' };
    if (current.consumed_at) return { ok: false, reason: 'used' };
    if (!current.live) return { ok: false, reason: 'expired' };
    if (current.failed_attempts >= MAX_FAILED_CODE_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };

    if (proof.kind === 'code') {
        await pool.query(
            `UPDATE "EmailChallenge" SET failed_attempts = failed_attempts + 1
             WHERE id = $1 AND consumed_at IS NULL AND failed_attempts < $2`,
            [challengeId, MAX_FAILED_CODE_ATTEMPTS],
        );
    }
    return { ok: false, reason: 'bad_secret' };
}
