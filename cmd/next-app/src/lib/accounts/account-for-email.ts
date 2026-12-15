import { randomUUID } from 'node:crypto';
import { pool } from '../db';
import { normalizeEmailAddress } from '../email/email-config';
import { UserRepo } from '../user-repo';

export type AccountMatch = 'confirmed_email' | 'tesla_email' | 'created' | 'inactive';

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
 * Lock the Tesla match while checking activity and claiming it. An inactive match must
 * stop resolution without writing the address or falling through to a new account.
 *
 * An unverified `User.email` can still exist for a short while after deploy (an old instance's
 * Tesla login wrote one), so the claim also takes such a row and overwrites it. Otherwise the
 * unverified address would block the new account's insert with a unique violation.
 */
async function matchExistingOnce(email: string): Promise<AccountForEmail | null> {
    const confirmed = await new UserRepo().getByConfirmedEmail(email);
    if (confirmed) return { userId: confirmed.id, match: confirmed.is_active === true ? 'confirmed_email' : 'inactive' };
    const { rows } = await pool.query<{ id: string; match: 'inactive' | 'tesla_email' }>(`
        WITH candidate AS (
            SELECT id, is_active FROM "User"
            WHERE LOWER(tesla_email) = LOWER($1) AND (email IS NULL OR email_verified_at IS NULL)
            FOR UPDATE
        ), claimed AS (
            UPDATE "User" SET email = $1, email_verified_at = now()
            FROM candidate WHERE "User".id = candidate.id AND candidate.is_active
            RETURNING "User".id
        )
        SELECT id, 'tesla_email' AS match FROM claimed
        UNION ALL
        SELECT id, 'inactive' AS match FROM candidate WHERE is_active IS NOT TRUE`, [email]);
    return rows.length ? { userId: rows[0].id, match: rows[0].match } : null;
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
export async function confirmEmailForAccount(userId: string, address: string, sessionVersion: number): Promise<ConfirmEmailResult> {
    const email = normalizeEmailAddress(address);
    try {
        const { rows } = await pool.query<{ previous_email: string | null }>(`
            WITH previous AS (
                SELECT id, CASE WHEN email_verified_at IS NOT NULL THEN email END AS previous_email
                FROM "User" WHERE id = $1 AND is_active AND session_version = $3 FOR UPDATE
            )
            UPDATE "User" SET email = $2, email_verified_at = now()
            FROM previous WHERE "User".id = previous.id
            RETURNING previous.previous_email`, [userId, email, sessionVersion]);
        if (rows.length === 0) throw new Error('account not found');
        return { ok: true, previousEmail: rows[0].previous_email };
    } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, reason: 'email_in_use' };
        throw error;
    }
}
