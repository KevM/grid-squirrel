import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query, connect } }));
import { claimCarryover, createCarryover, hashCarryoverSecret } from './session-carryover-repo';

// Run with npm run test:compact -- src/lib/accounts/session-carryover-repo.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migration = readFileSync(
    new URL('../../../db-migrations/20261215134634_session_carryover.sql', import.meta.url), 'utf8');

const SCHEMA = 'session_carryover_test';
const nonceHash = hashCarryoverSecret('nonce-secret');

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('SessionCarryover against PostgreSQL', () => {
    let pool: Pool;

    beforeAll(async () => {
        // Real connections: the concurrency test needs two sessions to race for one row.
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439, database: 'postgres',
            user: process.env.USER, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await pool.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
        }
        await pool.query(`CREATE TABLE IF NOT EXISTS "User" (id text PRIMARY KEY)`);
        await pool.query(`INSERT INTO "User" (id) VALUES ('u1'), ('u2') ON CONFLICT DO NOTHING`);
        await pool.query(migration);
        // Idempotent: a re-run must not fail on the table, policy or grants.
        await pool.query(migration);
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query(`TRUNCATE "SessionCarryover"`);
    });

    const rowOf = async (code: string) =>
        (await pool.query('SELECT * FROM "SessionCarryover" WHERE code_hash = $1', [hashCarryoverSecret(code)])).rows[0];

    it('stores only hashes: the raw code appears in no column', async () => {
        const code = await createCarryover({ userId: 'u1', sessionVersion: 3, nonceHash, nextPath: '/account' });
        const row = (await pool.query('SELECT * FROM "SessionCarryover"')).rows[0];

        expect(row.code_hash).toBe(hashCarryoverSecret(code));
        expect(row.nonce_hash).toBe(nonceHash);
        expect(Object.values(row).map(String)).not.toContain(code);
    });

    it('claims a code once: a second claim is \'used\'', async () => {
        const code = await createCarryover({ userId: 'u1', sessionVersion: 3, nonceHash, nextPath: '/account' });

        expect(await claimCarryover(code)).toEqual({
            ok: true, userId: 'u1', sessionVersion: 3, nonceHash, nextPath: '/account', sessionId: null, originalIat: null,
        });
        expect(await claimCarryover(code)).toEqual({ ok: false, reason: 'used' });
        expect((await rowOf(code)).consumed_at).not.toBeNull();
    });

    it('round-trips the session id and original issue time', async () => {
        const code = await createCarryover({
            userId: 'u1', sessionVersion: 3, nonceHash, nextPath: '/', sessionId: 'sid-1', originalIat: 1_800_000_000,
        });
        expect(await claimCarryover(code)).toMatchObject({ ok: true, sessionId: 'sid-1', originalIat: 1_800_000_000 });
    });

    it('claims once under two concurrent claims', async () => {
        const code = await createCarryover({ userId: 'u1', sessionVersion: 1, nonceHash, nextPath: '/' });

        const results = await Promise.all([claimCarryover(code), claimCarryover(code)]);

        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, reason: 'used' });
    });

    it('expires 60 seconds after creation', async () => {
        const code = await createCarryover({ userId: 'u1', sessionVersion: 1, nonceHash, nextPath: '/' });
        const row = await rowOf(code);
        const lifetimeMs = new Date(row.expires_at).getTime() - new Date(row.created_at).getTime();
        expect(lifetimeMs).toBe(60_000);
    });

    it('expired after 60 seconds', async () => {
        const code = await createCarryover({ userId: 'u1', sessionVersion: 1, nonceHash, nextPath: '/' });
        await pool.query(`UPDATE "SessionCarryover" SET expires_at = now() - interval '1 second' WHERE code_hash = $1`,
            [hashCarryoverSecret(code)]);

        expect(await claimCarryover(code)).toEqual({ ok: false, reason: 'expired' });
        expect((await rowOf(code)).consumed_at).toBeNull();
    });

    it('unknown code returns \'unknown\'', async () => {
        expect(await claimCarryover('never-issued')).toEqual({ ok: false, reason: 'unknown' });
    });

    it('deleting the user removes its carry-over rows', async () => {
        const code = await createCarryover({ userId: 'u2', sessionVersion: 1, nonceHash, nextPath: '/' });
        await pool.query(`DELETE FROM "User" WHERE id = 'u2'`);

        expect(await rowOf(code)).toBeUndefined();
        await pool.query(`INSERT INTO "User" (id) VALUES ('u2') ON CONFLICT DO NOTHING`);
    });

    it('prunes rows expired over a day ago on insert, keeps recent ones', async () => {
        await pool.query(`INSERT INTO "SessionCarryover" (code_hash, nonce_hash, user_id, session_version, next_path, expires_at)
            VALUES ('old-hash', 'h', 'u1', 1, '/', now() - interval '2 days'),
                   ('recent-hash', 'h', 'u1', 1, '/', now() - interval '1 hour')`);

        await createCarryover({ userId: 'u1', sessionVersion: 1, nonceHash, nextPath: '/' });

        const hashes = (await pool.query('SELECT code_hash FROM "SessionCarryover" ORDER BY code_hash')).rows.map(row => row.code_hash);
        expect(hashes).not.toContain('old-hash');
        expect(hashes).toContain('recent-hash');
    });
});
