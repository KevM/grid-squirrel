import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./db', () => ({ pool: { query } }));
import { UserRepo } from './user-repo';

// Run with npm run test:compact -- src/lib/user-connection-client.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migrations = ['20261118193518_user_tesla_subject_binding.sql', '20261214081054_user_connection_client.sql']
    .map(name => readFileSync(new URL(`../../db-migrations/${name}`, import.meta.url), 'utf8'));

const login = (teslaSubject: string, connectionClient: 'tesla:pwusage' | 'tesla:gridsquirrel') => ({
    userId: 'u1', teslaEmail: null, accessToken: 'access', refreshToken: 'refresh',
    tokenExpiresAt: Date.now() + 3600_000, teslaSubject, connectionClient,
});

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('User.connection_client against PostgreSQL', () => {
    let pool: Pool;
    const clientOf = async () => (await pool.query('SELECT connection_client FROM "User" WHERE id = $1', ['u1'])).rows[0]?.connection_client;

    beforeAll(async () => {
        // max:1 keeps this connection-local temporary table isolated from other tests.
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439,
            database: 'postgres', user: process.env.USER, max: 1 });
        await pool.query(`CREATE TEMP TABLE "User" (
            id text PRIMARY KEY, email text, tesla_email text, email_verified_at timestamptz, access_token text, refresh_token text, refresh_token_fp text,
            token_expires_at bigint, auth_status text DEFAULT 'active', is_active boolean DEFAULT true,
            fleet_api_base_url text, tesla_credential_generation integer NOT NULL DEFAULT 0,
            tesla_refresh_state text DEFAULT 'ready', tesla_refresh_attempt_id text,
            tesla_refresh_retry_after bigint DEFAULT 0, is_refreshing integer DEFAULT 0,
            refresh_lock_expires bigint DEFAULT 0
        )`);
        for (const migration of migrations) await pool.query(migration);
        await pool.query(readFileSync('db-migrations/20261216081054_user_tesla_disconnected_at.sql', 'utf8'));
        // Idempotent: a re-run must not fail on the column or the constraint.
        await pool.query(migrations[1]);
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => { await pool?.end(); });
    beforeEach(async () => { await pool.query('TRUNCATE "User"'); });

    it('existing rows default to tesla:pwusage', async () => {
        await pool.query(`INSERT INTO "User" (id) VALUES ('u1')`);
        expect(await clientOf()).toBe('tesla:pwusage');
    });

    it("new account records the login's app", async () => {
        expect(await new UserRepo().upsertOnTeslaAuth(login('sub-1', 'tesla:gridsquirrel'))).toBe('saved');
        expect(await clientOf()).toBe('tesla:gridsquirrel');
    });

    it("upsert moves an existing row to the login's app", async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_subject) VALUES ('u1', 'sub-1')`);
        expect(await clientOf()).toBe('tesla:pwusage');
        expect(await new UserRepo().upsertOnTeslaAuth(login('sub-1', 'tesla:gridsquirrel'))).toBe('saved');
        expect(await clientOf()).toBe('tesla:gridsquirrel');
    });

    it('subject conflict leaves the app unchanged', async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_subject) VALUES ('u1', 'sub-1')`);
        expect(await new UserRepo().upsertOnTeslaAuth(login('sub-2', 'tesla:gridsquirrel'))).toBe('subject-conflict');
        expect(await clientOf()).toBe('tesla:pwusage');
    });

    it('the check constraint rejects unknown apps', async () => {
        await pool.query(`INSERT INTO "User" (id) VALUES ('u1')`);
        await expect(pool.query(`UPDATE "User" SET connection_client = 'tesla:other' WHERE id = 'u1'`))
            .rejects.toMatchObject({ code: '23514' });
    });
});
