import { randomUUID } from 'node:crypto';
import { pool } from '@/lib/db';
import { beginTransaction, tryRollback } from '@/lib/pg-transaction';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { generateChallengeSecrets, hashChallengeSecret } from './email-challenge-secrets';

export type ChallengePurpose = 'sign_in' | 'email_change';

export type ConsumeResult =
    | { ok: true; purpose: ChallengePurpose; email: string; userId: string | null }
    | { ok: false; reason: 'unknown' | 'expired' | 'used' | 'bad_secret' | 'too_many_attempts' };

export type ChallengeProof = { kind: 'link' | 'code'; secret: string };

const MAX_FAILED_CODE_ATTEMPTS = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
    if (input.purpose === 'email_change' && !input.userId) throw new Error('An email change requires an account');
    const client = input.purpose === 'email_change' ? await pool.connect() : null;
    let discardClient = false;
    try {
        if (client) {
            await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
            // Serialize replacements per account. The separate expiry statement sees any
            // challenge committed by a concurrent request while this one waited for the lock.
            await client.query('SELECT id FROM "User" WHERE id = $1 FOR UPDATE', [input.userId]);
            await client.query(`UPDATE "EmailChallenge" SET expires_at = now()
                WHERE purpose = 'email_change' AND user_id = $1 AND consumed_at IS NULL AND expires_at > now()`,
                [input.userId]);
        }
        const result = await (client ?? pool).query<{ expires_at: Date }>(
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
        if (client) await client.query('COMMIT');
        return { challengeId, linkToken, code, expiresAt: result.rows[0].expires_at };
    } catch (error) {
        if (client) discardClient = !(await tryRollback(client));
        throw error;
    } finally {
        client?.release(discardClient);
    }
}

/**
 * One statement per proof kind. A code proof evaluates the hash and counts a wrong guess under the
 * row lock, so parallel wrong codes cannot all be checked against an attempt count that is still
 * below the cap. A link proof burns no attempts: a 32-byte token cannot be guessed.
 */
const CONSUME_SQL = {
    link: `UPDATE "EmailChallenge" SET consumed_at = CASE WHEN link_hash = $2 THEN now() ELSE NULL END
           WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND failed_attempts < $3
             AND purpose = $4 AND user_id IS NOT DISTINCT FROM $5
           RETURNING (consumed_at IS NOT NULL) AS matched, purpose, email, user_id, failed_attempts`,
    code: `UPDATE "EmailChallenge"
           SET consumed_at = CASE WHEN code_hash = $2 THEN now() ELSE NULL END,
               failed_attempts = failed_attempts + CASE WHEN code_hash = $2 THEN 0 ELSE 1 END
           WHERE id = $1 AND consumed_at IS NULL AND expires_at > now() AND failed_attempts < $3
             AND purpose = $4 AND user_id IS NOT DISTINCT FROM $5
           RETURNING (consumed_at IS NOT NULL) AS matched, purpose, email, user_id, failed_attempts`,
} as const;

/** Longest secret we will hash. A link token is 43 characters; anything longer is not one. */
const MAX_SECRET_LENGTH = 64;
const CODE_PATTERN = /^\d{6}$/;

interface ConsumeRow {
    matched: boolean;
    failed_attempts: number;
    purpose: ChallengePurpose;
    email: string;
    user_id: string | null;
}

/**
 * Consumes a challenge with either its link or its code. The conditional UPDATE does the work,
 * so two racing callers cannot both win and parallel wrong codes cannot exceed the attempt cap.
 * When it matches no row, a second read says why.
 *
 * Both statements scope by purpose and owner. A different account cannot spend a guess,
 * consume the challenge or learn whether it has already been used.
 */
export async function consumeEmailChallenge(
    challengeId: string,
    proof: ChallengeProof,
    ...scope: [purpose?: 'sign_in'] | [purpose: 'email_change', userId: string]
): Promise<ConsumeResult> {
    if (!UUID_PATTERN.test(challengeId)) return { ok: false, reason: 'unknown' };
    // Malformed input is refused before hashing and does not count as a guess.
    if (proof.secret.length > MAX_SECRET_LENGTH) return { ok: false, reason: 'bad_secret' };
    if (proof.kind === 'code' && !CODE_PATTERN.test(proof.secret)) return { ok: false, reason: 'bad_secret' };

    const [purpose = 'sign_in', userId = null] = scope;
    const hash = hashChallengeSecret(challengeId, proof.secret);
    const result = await pool.query<ConsumeRow>(CONSUME_SQL[proof.kind], [challengeId, hash, MAX_FAILED_CODE_ATTEMPTS, purpose, userId]);
    const row = result.rows[0];
    if (row) {
        if (row.matched) return { ok: true, purpose: row.purpose, email: row.email, userId: row.user_id };
        return { ok: false, reason: row.failed_attempts >= MAX_FAILED_CODE_ATTEMPTS ? 'too_many_attempts' : 'bad_secret' };
    }

    const state = await pool.query<{ consumed_at: Date | null; live: boolean; failed_attempts: number }>(
        `SELECT consumed_at, expires_at > now() AS live, failed_attempts
         FROM "EmailChallenge" WHERE id = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3`,
        [challengeId, purpose, userId],
    );
    const current = state.rows[0];
    if (!current) return { ok: false, reason: 'unknown' };
    if (current.consumed_at) return { ok: false, reason: 'used' };
    if (!current.live) return { ok: false, reason: 'expired' };
    if (current.failed_attempts >= MAX_FAILED_CODE_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' };
    // Only reachable if the row changed between the two statements; the guess is refused either way.
    return { ok: false, reason: 'bad_secret' };
}
