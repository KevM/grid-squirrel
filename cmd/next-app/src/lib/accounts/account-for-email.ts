import { randomUUID } from 'node:crypto';
import { pool } from '../db';
import { normalizeEmailAddress } from '../email/email-config';
import { UserRepo } from '../user-repo';

export type AccountMatch = 'confirmed_email' | 'tesla_email' | 'created';

export interface AccountForEmail {
    userId: string;
    match: AccountMatch;
}

export type ConfirmEmailResult = { ok: true; previousEmail: string | null } | { ok: false; reason: 'email_in_use' };

const UNIQUE_VIOLATION = '23505';

function isUniqueViolation(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === UNIQUE_VIOLATION;
}

/**
 * One pass over the two existing-account matches. The Tesla match is a single guarded UPDATE:
 * only a row with no confirmed email is claimed, so two concurrent completions cannot both win.
 *
 * Invariant: no row holds an unverified `User.email`. The migration moved every such address to
 * `tesla_email`, and only confirmation writes `User.email`, always with `email_verified_at`. So
 * step 1 needs no extra check beyond the verified predicate in `getByConfirmedEmail`.
 */
async function matchExistingOnce(email: string): Promise<AccountForEmail | null> {
    const confirmed = await new UserRepo().getByConfirmedEmail(email);
    if (confirmed) return { userId: confirmed.id, match: 'confirmed_email' };
    const claimed = await pool.query<{ id: string }>(`
        UPDATE "User" SET email = $1, email_verified_at = now()
        WHERE LOWER(tesla_email) = LOWER($1) AND email IS NULL
        RETURNING id`, [email]);
    return claimed.rows.length ? { userId: claimed.rows[0].id, match: 'tesla_email' } : null;
}

/** Steps 1 and 2, re-run once when a concurrent completion takes the address first. */
async function matchExisting(email: string): Promise<AccountForEmail | null> {
    try {
        return await matchExistingOnce(email);
    } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        return matchExistingOnce(email);
    }
}

/** The account a confirmed address signs in to: the confirmed owner, then the Tesla match, else a new account. */
export async function accountForConfirmedEmail(address: string): Promise<AccountForEmail> {
    const email = normalizeEmailAddress(address);
    const existing = await matchExisting(email);
    if (existing) return existing;
    const userId = randomUUID();
    try {
        await pool.query(
            `INSERT INTO "User" (id, email, email_verified_at, is_active) VALUES ($1, $2, now(), true)`,
            [userId, email]);
        return { userId, match: 'created' };
    } catch (error) {
        if (!isUniqueViolation(error)) throw error;
        // A concurrent call created the account for this address first.
        const raced = await matchExisting(email);
        if (raced) return raced;
        throw error;
    }
}

/**
 * Set the confirmed email of an existing account (email change). Refuses an address another
 * account already confirmed; the lower(email) unique index is what decides a race.
 */
export async function confirmEmailForAccount(userId: string, address: string): Promise<ConfirmEmailResult> {
    const email = normalizeEmailAddress(address);
    try {
        const { rows } = await pool.query<{ previous_email: string | null }>(`
            WITH previous AS (SELECT email FROM "User" WHERE id = $1)
            UPDATE "User" SET email = $2, email_verified_at = now()
            WHERE id = $1
            RETURNING (SELECT email FROM previous) AS previous_email`, [userId, email]);
        if (rows.length === 0) throw new Error('account not found');
        return { ok: true, previousEmail: rows[0].previous_email };
    } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, reason: 'email_in_use' };
        throw error;
    }
}
