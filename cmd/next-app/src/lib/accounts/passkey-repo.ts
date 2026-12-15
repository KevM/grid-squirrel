import { randomBytes } from 'node:crypto';
import type { AuthenticatorTransportFuture } from '@simplewebauthn/server';
import { pool } from '@/lib/db';
import { beginTransaction, tryRollback } from '@/lib/pg-transaction';

export const MAX_PASSKEYS_PER_ACCOUNT = 20;

/** A stored passkey in the library's shape: bytea as bytes, bigint as number. */
export interface StoredPasskey {
    id: string;
    userId: string;
    publicKey: Uint8Array<ArrayBuffer>;
    counter: number;
    transports: AuthenticatorTransportFuture[] | undefined;
    backedUp: boolean;
}

export interface PasskeySummary {
    id: string;
    createdAt: Date;
    lastUsedAt: Date | null;
}

export type ChallengePurpose = 'register' | 'authenticate';

export interface PasskeyAccountState {
    isActive: boolean;
    hasConfirmedEmail: boolean;
    /** The confirmed email; null when there is none. */
    email: string | null;
}

interface PasskeyRow {
    id: string;
    user_id: string;
    public_key: Buffer;
    counter: string | number;
    transports: string[] | null;
    backed_up: boolean;
}

// Transport hints are unsigned client data. Keep only known values, once each.
const TRANSPORTS: AuthenticatorTransportFuture[] = ['ble', 'cable', 'hybrid', 'internal', 'nfc', 'smart-card', 'usb'];

function sanitizeTransports(value: unknown): AuthenticatorTransportFuture[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const hints = TRANSPORTS.filter(transport => value.includes(transport));
    return hints.length ? hints : undefined;
}

function toStored(row: PasskeyRow): StoredPasskey {
    return {
        id: row.id,
        userId: row.user_id,
        publicKey: new Uint8Array(row.public_key),
        counter: Number(row.counter),
        transports: sanitizeTransports(row.transports),
        backedUp: row.backed_up,
    };
}

export async function listPasskeys(userId: string): Promise<StoredPasskey[]> {
    const { rows } = await pool.query<PasskeyRow>(
        `SELECT id, user_id, public_key, counter, transports, backed_up FROM "Passkey" WHERE user_id = $1 ORDER BY created_at`,
        [userId]);
    return rows.map(toStored);
}

export async function listPasskeySummaries(userId: string): Promise<PasskeySummary[]> {
    const { rows } = await pool.query<{ id: string; created_at: Date; last_used_at: Date | null }>(
        `SELECT id, created_at, last_used_at FROM "Passkey" WHERE user_id = $1 ORDER BY created_at`,
        [userId]);
    return rows.map(row => ({ id: row.id, createdAt: row.created_at, lastUsedAt: row.last_used_at }));
}

export async function getPasskey(id: string): Promise<StoredPasskey | null> {
    const { rows } = await pool.query<PasskeyRow>(
        `SELECT id, user_id, public_key, counter, transports, backed_up FROM "Passkey" WHERE id = $1`, [id]);
    return rows[0] ? toStored(rows[0]) : null;
}

/** Returns null for a revoked session, an unavailable account or a duplicate credential ID. */
export async function insertPasskey(input: {
    sessionVersion: number;
    id: string;
    userId: string;
    publicKey: Uint8Array;
    counter: number;
    transports: readonly string[] | undefined;
    backedUp: boolean;
}): Promise<{ id: string; createdAt: Date } | 'passkey_limit' | null> {
    const client = await pool.connect();
    let discardClient = false;
    try {
        await beginTransaction(client, 'ISOLATION LEVEL READ COMMITTED');
        // Sign-out can revoke the session after challenge consumption. Check it under the same lock.
        // Count in a fresh statement after the lock. A concurrent registration may
        // have filled the last slot while this transaction waited for the account.
        const account = await client.query(
            `SELECT id FROM "User" WHERE id = $1 AND is_active AND email IS NOT NULL
               AND email_verified_at IS NOT NULL AND session_version = $2 FOR UPDATE`, [input.userId, input.sessionVersion]);
        if (!account.rowCount) {
            await client.query('ROLLBACK');
            return null;
        }
        const count = await client.query<{ total: number }>(
            'SELECT count(*)::int AS total FROM "Passkey" WHERE user_id = $1', [input.userId]);
        if (count.rows[0].total >= MAX_PASSKEYS_PER_ACCOUNT) {
            await client.query('ROLLBACK');
            return 'passkey_limit';
        }
        const { rows } = await client.query<{ id: string; created_at: Date }>(
            `INSERT INTO "Passkey" (id, user_id, public_key, counter, transports, backed_up)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (id) DO NOTHING
             RETURNING id, created_at`,
            [input.id, input.userId, Buffer.from(input.publicKey), input.counter,
                sanitizeTransports(input.transports) ?? null, input.backedUp]);
        await client.query('COMMIT');
        return rows[0] ? { id: rows[0].id, createdAt: rows[0].created_at } : null;
    } catch (error) {
        discardClient = !(await tryRollback(client));
        throw error;
    } finally {
        client.release(discardClient);
    }
}

/** True when a passkey owned by this user was removed. */
export async function deletePasskey(userId: string, id: string): Promise<boolean> {
    const result = await pool.query(`DELETE FROM "Passkey" WHERE id = $1 AND user_id = $2`, [id, userId]);
    return (result.rowCount ?? 0) > 0;
}

export async function recordPasskeyUse(key: Pick<StoredPasskey, 'id' | 'userId' | 'publicKey'>, counter: number): Promise<boolean> {
    // Recheck under the row lock after verification. Synced passkeys may report zero on every use.
    const result = await pool.query(
        `UPDATE "Passkey" SET counter = $2, last_used_at = now()
         WHERE id = $1 AND user_id = $3 AND public_key = $4
           AND (counter < $2 OR (counter = 0 AND $2 = 0))`,
        [key.id, counter, key.userId, Buffer.from(key.publicKey)]);
    return (result.rowCount ?? 0) > 0;
}

/** The account's WebAuthn user handle, drawn and stored on first use. Never the user id. */
export async function ensureUserHandle(userId: string): Promise<string> {
    const read = async (): Promise<string | null> => {
        const { rows } = await pool.query<{ webauthn_user_handle: string | null }>(
            `SELECT webauthn_user_handle FROM "User" WHERE id = $1`, [userId]);
        if (!rows[0]) throw new Error('Cannot create a passkey user handle for an unknown account');
        return rows[0].webauthn_user_handle;
    };
    const existing = await read();
    if (existing) return existing;
    // Only a row with no handle is written; a concurrent first registration that wins is re-read.
    const { rows } = await pool.query<{ webauthn_user_handle: string }>(
        `UPDATE "User" SET webauthn_user_handle = $2 WHERE id = $1 AND webauthn_user_handle IS NULL
         RETURNING webauthn_user_handle`,
        [userId, randomBytes(32).toString('base64url')]);
    if (rows[0]) return rows[0].webauthn_user_handle;
    const raced = await read();
    if (!raced) throw new Error('Passkey user handle missing after a concurrent write');
    return raced;
}

export async function getPasskeyAccountState(userId: string): Promise<PasskeyAccountState | null> {
    const { rows } = await pool.query<{ is_active: boolean | null; email: string | null; email_verified_at: Date | null }>(
        `SELECT is_active, email, email_verified_at FROM "User" WHERE id = $1`, [userId]);
    const row = rows[0];
    if (!row) return null;
    return {
        isActive: row.is_active === true,
        hasConfirmedEmail: row.email !== null && row.email_verified_at !== null,
        email: row.email !== null && row.email_verified_at !== null ? row.email : null,
    };
}

/** Stores a ceremony's challenge for five minutes and returns the id to hand to the browser. Also drops old rows. */
export async function createWebAuthnChallenge(input: { purpose: ChallengePurpose; userId: string | null; challenge: string }): Promise<string> {
    await pool.query(`DELETE FROM "WebAuthnChallenge" WHERE expires_at < now() - interval '1 hour'`);
    const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO "WebAuthnChallenge" (id, purpose, user_id, challenge, expires_at)
         VALUES (gen_random_uuid(), $1, $2, $3, now() + interval '5 minutes')
         RETURNING id`,
        [input.purpose, input.userId, input.challenge]);
    return rows[0].id;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Consumes a challenge: one conditional UPDATE, so a challenge is used once even when two requests
 * race. A registration challenge is bound to its account; an authentication challenge has none.
 * Returns null for anything unknown, expired, used or of the other purpose.
 */
export async function consumeWebAuthnChallenge(
    id: string, purpose: ChallengePurpose, userId: string | null,
): Promise<string | null> {
    if (!UUID_PATTERN.test(id)) return null;
    const { rows } = await pool.query<{ challenge: string }>(
        `UPDATE "WebAuthnChallenge" SET consumed_at = now()
         WHERE id = $1 AND purpose = $2 AND user_id IS NOT DISTINCT FROM $3
           AND consumed_at IS NULL AND expires_at > now()
         RETURNING challenge`,
        [id, purpose, userId]);
    return rows[0]?.challenge ?? null;
}
