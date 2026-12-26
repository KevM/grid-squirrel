import { isSessionLive, type SessionIdentity } from '../session-revocation-repo';
import type { PoolClient } from 'pg';
import { pool } from '@/lib/db';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { beginTransaction, tryRollback } from '@/lib/pg-transaction';
import type { ConnectAccountSummary } from './provider-connect';

export type FoldRefusal = 'not_empty' | 'claimed' | 'inactive' | 'missing' | 'stale_session' | 'email_changed';
export type FoldResult = { ok: true; targetSessionVersion: number } | { ok: false; reason: FoldRefusal };

export interface FoldInput {
    from: string;
    into: string;
    /** Refuse with `stale_session` unless `into`'s session_version still equals this (under the lock). */
    expectedIntoSessionVersion?: number;
    /** Refuse with `stale_session` unless `from`'s session_version still equals this (under the lock). */
    expectedFromSessionVersion?: number;
    sourceSession?: SessionIdentity;
    /** Refuse with `email_changed` unless `from` still holds this address (under the lock). */
    expectedFromEmail?: string;
}

/**
 * The table and column of every row that carries an account id without cascading it away on a
 * merge. An account owning or having created any such row is not empty. Exported so a test can
 * check each one against the migrations (the PostgreSQL tests build their own tables).
 */
export const ACCOUNT_OWNERSHIP_COLUMNS: readonly (readonly [table: string, column: string])[] = [
    ['HomeMembership', 'account_id'],
    ['HomeMembershipRemoval', 'account_id'],
    ['SiteMember', 'user_id'],
    ['Site', 'user_id'],
    ['OAuthGrant', 'user_id'],
    ['TrmnlInstallation', 'installed_by_user_id'],
    ['SiteCalendarSubscription', 'created_by_user_id'],
    ['BatteryHoldActivity', 'user_id'],
];

/** SQL boolean over `"User" u`: no Tesla login, not an admin, and nothing the account owns or created. */
const IS_EMPTY_SQL = `(
    u.tesla_subject IS NULL AND (u.refresh_token IS NULL OR u.refresh_token = '')
    AND NOT ('admin' = ANY(COALESCE(u.roles, '{}'::text[])))
${ACCOUNT_OWNERSHIP_COLUMNS.map(([table, column]) => `    AND NOT EXISTS (SELECT 1 FROM "${table}" x WHERE x.${column} = u.id)`).join('\n')}
)`;

interface SummaryRow {
    id: string;
    is_active: boolean | null;
    email: string | null;
    email_verified_at: Date | null;
    is_empty: boolean;
}

function toSummary(row: SummaryRow): ConnectAccountSummary {
    return {
        id: row.id,
        isActive: row.is_active !== false,
        confirmedEmail: row.email_verified_at ? row.email : null,
        isEmpty: row.is_empty,
    };
}

/**
 * What the connect decision needs to know about an account. "Empty" means no Tesla login (subject or
 * refresh token), no admin role and no row owned or created by the account in the tables listed in
 * `IS_EMPTY_SQL`.
 */
export async function getConnectAccountSummary(userId: string): Promise<ConnectAccountSummary | null> {
    const { rows } = await pool.query<SummaryRow>(
        `SELECT u.id, u.is_active, u.email, u.email_verified_at, ${IS_EMPTY_SQL} AS is_empty
           FROM "User" u WHERE u.id = $1`, [userId]);
    return rows[0] ? toSummary(rows[0]) : null;
}

/**
 * Moves the email, its confirmation, the WebAuthn user handle and the passkeys of an empty account
 * (`from`) onto an unclaimed active account (`into`), then deletes `from`. Both rows are locked in id
 * order (so two folds cannot deadlock) and every condition is rechecked under the lock; a refusal
 * changes nothing. The email and handle are cleared on `from` first because both are unique.
 */
export async function foldEmptyAccount(input: FoldInput): Promise<FoldResult> {
    const { from, into } = input;
    if (from === into) {
        throw new Error('foldEmptyAccount needs two different accounts');
    }
    const client = await pool.connect();
    let discardClient = false;
    try {
        const result = await foldLocked(client, input);
        if (!result.ok) {
            logEvent('warn', 'accounts.fold.failed', {
                stage: result.reason, account: accountFingerprint(from), resolvedAccount: accountFingerprint(into),
            });
        }
        return result;
    } catch (error) {
        discardClient = !(await tryRollback(client));
        throw error;
    } finally {
        client.release(discardClient);
    }
}

async function foldLocked(client: PoolClient, input: FoldInput): Promise<FoldResult> {
    const { from, into, expectedIntoSessionVersion, expectedFromSessionVersion, expectedFromEmail } = input;
    await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
    const { rows } = await client.query<SummaryRow & { webauthn_user_handle: string | null; session_version: number }>(
        `SELECT u.id, u.is_active, u.email, u.email_verified_at, u.webauthn_user_handle, u.session_version, false AS is_empty
           FROM "User" u WHERE u.id = ANY($1::text[]) ORDER BY u.id FOR UPDATE OF u`, [[from, into]]);
    const source = rows.find(row => row.id === from);
    const target = rows.find(row => row.id === into);
    // Emptiness is read in a statement of its own, after the lock: a row inserted for `from` before the
    // lock was taken is committed (an uncommitted insert holds a key-share lock and made the lock wait).
    if (source) {
        const empty = await client.query<{ is_empty: boolean }>(
            `SELECT ${IS_EMPTY_SQL} AS is_empty FROM "User" u WHERE u.id = $1`, [from]);
        source.is_empty = empty.rows[0]?.is_empty ?? false;
    }
    // The caller passes the version of the session it acts for (`into`'s for an email confirmation,
    // `from`'s for a Tesla connect), so a sign out everywhere that lands first stops the fold instead
    // of racing it. An email confirmation also passes the address it proved, which `from` must still hold.
    const stale = (input.sourceSession && !await isSessionLive(input.sourceSession, client))
        || (target && expectedIntoSessionVersion !== undefined && target.session_version !== expectedIntoSessionVersion)
        || (source && expectedFromSessionVersion !== undefined && source.session_version !== expectedFromSessionVersion);
    const emailChanged = source && expectedFromEmail !== undefined
        && normalizeEmailAddress(source.email ?? '') !== normalizeEmailAddress(expectedFromEmail);
    const refusal = refusalFor(source, target) ?? (stale ? 'stale_session' : emailChanged ? 'email_changed' : null);
    if (refusal || !source || !target) {
        await client.query('ROLLBACK');
        return { ok: false, reason: refusal ?? 'missing' };
    }
    await client.query(
        'UPDATE "User" SET email = NULL, email_verified_at = NULL, webauthn_user_handle = NULL WHERE id = $1', [from]);
    await client.query(
        'UPDATE "User" SET email = $2, email_verified_at = $3, webauthn_user_handle = $4 WHERE id = $1',
        [into, source.email, source.email_verified_at, source.webauthn_user_handle]);
    await client.query('UPDATE "Passkey" SET user_id = $2 WHERE user_id = $1', [from, into]);
    await client.query('DELETE FROM "User" WHERE id = $1', [from]);
    await client.query('COMMIT');
    return { ok: true, targetSessionVersion: target.session_version };
}

function refusalFor(source: SummaryRow | undefined, target: SummaryRow | undefined): FoldRefusal | null {
    if (!source || !target) return 'missing';
    if (source.is_active === false || target.is_active === false) return 'inactive';
    if (target.email_verified_at) return 'claimed';
    if (!source.is_empty) return 'not_empty';
    return null;
}
