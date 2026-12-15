import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { connect, query } = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { connect, query } }));
import {
    consumeWebAuthnChallenge, createWebAuthnChallenge, deletePasskey, ensureUserHandle, getPasskey,
    getPasskeyAccountState, insertPasskey, listPasskeySummaries, recordPasskeyUse,
} from './passkey-repo';

// Run with npm run test:compact -- src/lib/accounts/passkey-repo.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migration = ['20261214194121_passkeys.sql', '20261214194653_passkey_challenge_expiry_index.sql']
    .map(name => readFileSync(new URL(`../../../db-migrations/${name}`, import.meta.url), 'utf8')).join('\n');

const SCHEMA = 'passkey_repo_test';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('Passkey tables against PostgreSQL', () => {
    let pool: Pool;

    beforeAll(async () => {
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439, database: 'postgres',
            user: process.env.USER, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await pool.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
        }
        await pool.query(`CREATE TABLE IF NOT EXISTS "User" (id text PRIMARY KEY, email text, email_verified_at timestamptz, is_active boolean, session_version integer NOT NULL DEFAULT 0)`);
        await pool.query(migration);
        // Idempotent: a re-run must not fail on tables, indexes or grants.
        await pool.query(migration);
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query(`TRUNCATE "User" CASCADE`);
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at, is_active) VALUES
            ('u1', 'rider@example.com', now(), true), ('u2', 'other@example.com', now(), true), ('u3', 'bare@example.com', NULL, true)`);
    });

    const passkey = (id: string, userId = 'u1') => ({
        id, userId, sessionVersion: 0, publicKey: new Uint8Array([1, 2, 3, 250]), counter: 7, transports: ['internal'], backedUp: true,
    });

    it('round-trips a passkey in the library\'s shape', async () => {
        expect(await insertPasskey(passkey('cred-a'))).toMatchObject({ id: 'cred-a' });

        expect(await getPasskey('cred-a')).toEqual({
            id: 'cred-a', userId: 'u1', publicKey: new Uint8Array([1, 2, 3, 250]), counter: 7, transports: ['internal'], backedUp: true,
        });
        expect(await getPasskey('nope')).toBeNull();
    });

    it('rejects a registration revoked after challenge consumption', async () => {
        const id = await createWebAuthnChallenge({ purpose: 'register', userId: 'u1', challenge: 'chal' });
        expect(await consumeWebAuthnChallenge(id, 'register', 'u1')).toBe('chal');
        await pool.query(`UPDATE "User" SET session_version = session_version + 1 WHERE id = 'u1'`);

        expect(await insertPasskey(passkey('stale'))).toBeNull();
        expect(await getPasskey('stale')).toBeNull();
        expect(await insertPasskey({ ...passkey('fresh'), sessionVersion: 1 })).toMatchObject({ id: 'fresh' });
    });

    it('concurrent registrations cannot exceed 20 credentials on one account', async () => {
        for (let i = 0; i < 19; i++) await insertPasskey(passkey(`existing-${i}`));
        const results = await Promise.all([insertPasskey(passkey('a')), insertPasskey(passkey('b'))]);
        expect(results.filter(result => result === 'passkey_limit')).toHaveLength(1);
        expect(await listPasskeySummaries('u1')).toHaveLength(20);
        expect(await insertPasskey(passkey('other', 'u2'))).toMatchObject({ id: 'other' });
        await deletePasskey('u1', 'existing-0');
        expect(await insertPasskey(passkey('new'))).toMatchObject({ id: 'new' });
    });

    it('rejects a use after deletion and cannot update a replacement owned by another account', async () => {
        const key = passkey('removed');
        await insertPasskey(key);
        await deletePasskey('u1', key.id);
        expect(await recordPasskeyUse(key, 10)).toBe(false);
        await insertPasskey(passkey(key.id, 'u2'));
        expect(await recordPasskeyUse(key, 10)).toBe(false);
        expect((await getPasskey(key.id))?.counter).toBe(7);
    });

    it('rechecks the account under lock before inserting a credential', async () => {
        await pool.query(`UPDATE "User" SET is_active = false WHERE id = 'u1'`);
        expect(await insertPasskey(passkey('inactive'))).toBeNull();
        expect(await insertPasskey(passkey('unconfirmed', 'u3'))).toBeNull();
    });

    it('holds counters past 2^31 and refuses a duplicate credential id', async () => {
        await insertPasskey({ ...passkey('cred-a'), counter: 3_000_000_000 });

        expect((await getPasskey('cred-a'))?.counter).toBe(3_000_000_000);
        expect(await insertPasskey(passkey('cred-a', 'u2'))).toBeNull();
    });

    it('records a use with the new counter and a timestamp', async () => {
        await insertPasskey(passkey('cred-a'));
        expect((await listPasskeySummaries('u1'))[0].lastUsedAt).toBeNull();

        expect(await recordPasskeyUse(passkey('cred-a'), 8)).toBe(true);

        expect((await getPasskey('cred-a'))?.counter).toBe(8);
        expect((await listPasskeySummaries('u1'))[0].lastUsedAt).toBeInstanceOf(Date);
    });

    it('deletes only the owner\'s passkey', async () => {
        await insertPasskey(passkey('cred-a'));

        expect(await deletePasskey('u2', 'cred-a')).toBe(false);
        expect(await getPasskey('cred-a')).not.toBeNull();
        expect(await deletePasskey('u1', 'cred-a')).toBe(true);
        expect(await getPasskey('cred-a')).toBeNull();
    });

    it('deleting the account deletes its passkeys and challenges', async () => {
        await insertPasskey(passkey('cred-a'));
        await createWebAuthnChallenge({ purpose: 'register', userId: 'u1', challenge: 'c' });

        await pool.query(`DELETE FROM "User" WHERE id = 'u1'`);

        expect((await pool.query(`SELECT 1 FROM "Passkey"`)).rowCount).toBe(0);
        expect((await pool.query(`SELECT 1 FROM "WebAuthnChallenge"`)).rowCount).toBe(0);
    });

    it('stores only distinct known transport hints and filters older rows on read', async () => {
        const transports = ['internal', 'invalid', 'internal', 'usb'];
        await insertPasskey({ ...passkey('cred-a'), transports });
        expect((await pool.query('SELECT transports FROM "Passkey"')).rows[0].transports).toEqual(['internal', 'usb']);
        await pool.query('UPDATE "Passkey" SET transports = $1', [transports]);
        expect((await getPasskey('cred-a'))?.transports).toEqual(['internal', 'usb']);
    });

    it('rejects stale counters without stamping last use and accepts a concurrent increment only once', async () => {
        const key = { ...passkey('cred-a'), counter: 10 };
        await insertPasskey(key);
        expect(await recordPasskeyUse(key, 4)).toBe(false);
        expect(await recordPasskeyUse(key, 10)).toBe(false);
        expect((await listPasskeySummaries('u1'))[0].lastUsedAt).toBeNull();

        const attempts = await Promise.all([recordPasskeyUse(key, 11), recordPasskeyUse(key, 11)]);
        expect(attempts.filter(Boolean)).toHaveLength(1);
        expect((await getPasskey('cred-a'))?.counter).toBe(11);
        expect((await listPasskeySummaries('u1'))[0].lastUsedAt).toBeInstanceOf(Date);
    });

    it('records repeated uses for a synced passkey whose counter stays at 0', async () => {
        const key = { ...passkey('cred-a'), counter: 0 };
        await insertPasskey(key);
        expect(await recordPasskeyUse(key, 0)).toBe(true);
        expect(await recordPasskeyUse(key, 0)).toBe(true);
        expect((await listPasskeySummaries('u1'))[0].lastUsedAt).toBeInstanceOf(Date);
    });

    it('does not rewrite the User row when a handle exists', async () => {
        const handle = await ensureUserHandle('u1');
        const before = (await pool.query(`SELECT xmin::text AS x FROM "User" WHERE id = 'u1'`)).rows[0].x;

        expect(await ensureUserHandle('u1')).toBe(handle);

        expect((await pool.query(`SELECT xmin::text AS x FROM "User" WHERE id = 'u1'`)).rows[0].x).toBe(before);
    });

    it('draws a 32-byte user handle once and keeps it', async () => {
        const handle = await ensureUserHandle('u1');

        expect(Buffer.from(handle, 'base64url')).toHaveLength(32);
        expect(await ensureUserHandle('u1')).toBe(handle);
        expect(await ensureUserHandle('u2')).not.toBe(handle);
        await expect(ensureUserHandle('missing')).rejects.toThrow();
    });

    it('reads whether an account is active with a confirmed email', async () => {
        expect(await getPasskeyAccountState('u1')).toEqual({ isActive: true, hasConfirmedEmail: true, email: 'rider@example.com' });
        expect(await getPasskeyAccountState('u3')).toEqual({ isActive: true, hasConfirmedEmail: false, email: null });
        expect(await getPasskeyAccountState('missing')).toBeNull();
    });

    describe('challenges', () => {
        it('a challenge is consumed once', async () => {
            const id = await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: 'chal' });

            expect(await consumeWebAuthnChallenge(id, 'authenticate', null)).toBe('chal');
            expect(await consumeWebAuthnChallenge(id, 'authenticate', null)).toBeNull();
        });

        it('is bound to its purpose and account', async () => {
            const id = await createWebAuthnChallenge({ purpose: 'register', userId: 'u1', challenge: 'chal' });

            expect(await consumeWebAuthnChallenge(id, 'authenticate', null)).toBeNull();
            expect(await consumeWebAuthnChallenge(id, 'register', 'u2')).toBeNull();
            expect(await consumeWebAuthnChallenge(id, 'register', null)).toBeNull();
            expect(await consumeWebAuthnChallenge(id, 'register', 'u1')).toBe('chal');
        });

        it('expires after five minutes', async () => {
            const id = await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: 'chal' });
            const { rows } = await pool.query(`SELECT expires_at - now() AS left FROM "WebAuthnChallenge" WHERE id = $1`, [id]);
            expect(rows[0].left.minutes).toBe(4);

            await pool.query(`UPDATE "WebAuthnChallenge" SET expires_at = now() - interval '1 second' WHERE id = $1`, [id]);

            expect(await consumeWebAuthnChallenge(id, 'authenticate', null)).toBeNull();
        });

        it('prunes only challenges that expired more than an hour ago', async () => {
            const old = await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: 'old' });
            const recent = await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: 'recent' });
            await pool.query(`UPDATE "WebAuthnChallenge" SET expires_at = now() - interval '61 minutes' WHERE id = $1`, [old]);
            await pool.query(`UPDATE "WebAuthnChallenge" SET expires_at = now() - interval '30 minutes' WHERE id = $1`, [recent]);

            await createWebAuthnChallenge({ purpose: 'authenticate', userId: null, challenge: 'new' });

            const ids = (await pool.query(`SELECT id FROM "WebAuthnChallenge"`)).rows.map(row => row.id);
            expect(ids).toContain(recent);
            expect(ids).not.toContain(old);
        });

        it('has an index on expires_at', async () => {
            // Reads the catalogs directly: pg_indexes calls pg_get_indexdef(), which can fail on another
            // test file's index while its schema is being dropped in parallel.
            const { rows } = await pool.query(
                `SELECT 1 FROM pg_index i
                   JOIN pg_class t ON t.oid = i.indrelid
                   JOIN pg_namespace n ON n.oid = t.relnamespace
                   JOIN pg_attribute a ON a.attrelid = t.oid AND a.attnum = i.indkey[0]
                  WHERE n.nspname = $1 AND t.relname = 'WebAuthnChallenge' AND i.indnatts = 1 AND a.attname = 'expires_at'`,
                [SCHEMA]);
            expect(rows).toHaveLength(1);
        });

        it('reads a malformed id as unknown without querying', async () => {
            expect(await consumeWebAuthnChallenge('not-a-uuid', 'authenticate', null)).toBeNull();
        });
    });
});
