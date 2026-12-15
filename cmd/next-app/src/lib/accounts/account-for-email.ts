import { randomUUID } from 'node:crypto';
import { pool } from '../db';
import { normalizeEmailAddress } from '../email/email-config';
import { UserRepo } from '../user-repo';
import { accountsSignInEnabled } from './accounts-flag';
import { foldEmptyAccount, getConnectAccountSummary } from './account-fold';

export type AccountMatch = 'confirmed_email' | 'tesla_email' | 'created' | 'inactive';

export interface AccountForEmail {
    userId: string;
    match: AccountMatch;
}

export type ConfirmEmailResult =
    | { ok: true; previousEmail: string | null; folded: boolean }
    | { ok: false; reason: 'email_in_use' | 'tesla_email_of_other_account' };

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

/** Another active account whose Tesla email is this address and that has no confirmed email of its own. */
async function otherAccountHasTeslaEmail(userId: string, email: string): Promise<boolean> {
    const { rows } = await pool.query(
        `SELECT 1 FROM "User"
         WHERE id <> $1 AND is_active IS NOT FALSE AND LOWER(tesla_email) = LOWER($2) AND email_verified_at IS NULL
         LIMIT 1`, [userId, email]);
    return rows.length > 0;
}

/**
 * An empty account that holds the address confirmed is folded into the signed-in account when that
 * one has no confirmed email. Returns true when a fold happened and false when there was nothing to
 * fold; null when the address cannot be freed.
 */
/** True after a fold, false with no holder, null to refuse (`email_in_use`); throws `account not found` for a revoked session. */
async function foldEmptyHolder(userId: string, email: string, sessionVersion: number): Promise<boolean | null> {
    const { rows } = await pool.query<{ id: string }>(
        `SELECT id FROM "User" WHERE id <> $1 AND LOWER(email) = LOWER($2) AND email_verified_at IS NOT NULL LIMIT 1`,
        [userId, email]);
    if (rows.length === 0) return false;
    if (!accountsSignInEnabled()) return null;
    const [holder, own] = await Promise.all([getConnectAccountSummary(rows[0].id), getConnectAccountSummary(userId)]);
    if (!holder?.isEmpty || !holder.isActive || !own || own.confirmedEmail) return null;
    const folded = await foldEmptyAccount({
        from: holder.id, into: userId, expectedIntoSessionVersion: sessionVersion, expectedFromEmail: email,
    });
    if (!folded.ok && folded.reason === 'stale_session') throw new Error('account not found');
    // The holder moved to another address before the lock: it no longer holds this one, so there is
    // nothing to fold and the update below (and its unique index) decides.
    if (!folded.ok && folded.reason === 'email_changed') return false;
    return folded.ok ? true : null;
}

/**
 * Set the confirmed email of an existing account (email change). Refuses an address that is another
 * unclaimed account's Tesla email, and one another account already confirmed, unless that account is
 * empty and is folded into this one. The lower(email) unique index is what decides a race.
 */
export async function confirmEmailForAccount(userId: string, address: string, sessionVersion: number): Promise<ConfirmEmailResult> {
    const email = normalizeEmailAddress(address);
    if (await otherAccountHasTeslaEmail(userId, email)) return { ok: false, reason: 'tesla_email_of_other_account' };
    const folded = await foldEmptyHolder(userId, email, sessionVersion);
    if (folded === null) return { ok: false, reason: 'email_in_use' };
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
        return { ok: true, previousEmail: folded ? null : rows[0].previous_email, folded };
    } catch (error) {
        if (isUniqueViolation(error)) return { ok: false, reason: 'email_in_use' };
        throw error;
    }
}
