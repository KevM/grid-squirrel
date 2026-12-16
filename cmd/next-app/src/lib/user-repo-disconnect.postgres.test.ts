import { readFileSync } from 'node:fs';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./db', () => ({ pool: { query } }));
import { UserRepo } from './user-repo';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('disconnect Tesla against PostgreSQL', () => {
    let pool: Pool;
    const repo = new UserRepo();
    const readUser = async () => (await pool.query('SELECT * FROM "User" WHERE id = $1', ['user-1'])).rows[0];

    beforeAll(async () => {
        vi.stubEnv('TOKEN_ENCRYPTION_KEYS', 'test:' + Buffer.alloc(32, 1).toString('base64'));
        vi.stubEnv('TOKEN_FINGERPRINT_KEY', Buffer.alloc(32, 2).toString('base64'));
        // One connection keeps the temporary table private to this suite.
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439,
            database: 'postgres', user: process.env.USER, max: 1 });
        await pool.query(`CREATE TEMP TABLE "User" (
            id text PRIMARY KEY, created_at timestamp, email text, tesla_email text, email_verified_at timestamptz,
            access_token text, refresh_token text, refresh_token_fp text, token_expires_at bigint,
            auth_status text, is_active boolean, fleet_api_base_url text, tesla_subject text,
            connection_client text, tesla_credential_generation integer, tesla_refresh_state text,
            tesla_refresh_attempt_id text, tesla_refresh_retry_after bigint, is_refreshing integer,
            refresh_lock_expires bigint
        )`);
        const migration = readFileSync('db-migrations/20261216081054_user_tesla_disconnected_at.sql', 'utf8');
        await pool.query(migration);
        await pool.query(migration);
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await pool?.end();
    });

    beforeEach(async () => {
        await pool.query(`TRUNCATE "User";
            INSERT INTO "User" (id, access_token, refresh_token, refresh_token_fp, auth_status, is_active,
                tesla_subject, connection_client, tesla_credential_generation, tesla_refresh_state,
                tesla_refresh_attempt_id, is_refreshing, refresh_lock_expires)
            VALUES ('user-1', 'enc', 'enc', 'fp', 'active', true, 'sub-1', 'tesla:gridsquirrel',
                3, 'in_flight', 'attempt-1', 1, 999)`);
    });

    it('loads account details without reading credentials', async () => {
        expect(await repo.getAccountDetails('user-1')).toEqual({
            id: 'user-1', email: null, email_verified_at: null, tesla_email: null,
            created_at: null, tesla_disconnected_at: null, connection_client: 'tesla:gridsquirrel',
        });
    });

    it('reads the connection app without needing valid token envelopes', async () => {
        expect(await repo.getConnectionClient('user-1')).toBe('tesla:gridsquirrel');
        expect(await repo.getConnectionClient('missing')).toBeNull();
    });

    it('clears the credentials and lease but preserves identity and account eligibility', async () => {
        expect(await repo.disconnectTesla('user-1')).toBe('disconnected');
        expect(await readUser()).toMatchObject({
            access_token: null, refresh_token: null, refresh_token_fp: null, auth_status: 'revoked',
            tesla_refresh_state: 'reconnect_required', tesla_refresh_attempt_id: null,
            is_refreshing: 0, refresh_lock_expires: '0', tesla_credential_generation: 4,
            tesla_subject: 'sub-1', connection_client: 'tesla:gridsquirrel', is_active: true,
            tesla_disconnected_at: expect.any(Date),
        });
    });

    it('blocks a refresh save keyed by the previous attempt', async () => {
        await repo.disconnectTesla('user-1');
        const saved = await pool.query(`UPDATE "User" SET refresh_token = 'new'
            WHERE id = $1 AND tesla_refresh_attempt_id = $2`, ['user-1', 'attempt-1']);
        expect(saved.rowCount).toBe(0);
    });

    it('leaves the row untouched on a second disconnect', async () => {
        await repo.disconnectTesla('user-1');
        const before = await readUser();
        expect(await repo.disconnectTesla('user-1')).toBe('already_disconnected');
        expect(await readUser()).toEqual(before);
    });

    it('matches the shared site repairConnections predicate', async () => {
        await repo.disconnectTesla('user-1');
        const { rows } = await pool.query(`SELECT (refresh_token IS NULL OR auth_status = 'revoked')
            AS movable FROM "User" WHERE id = $1`, ['user-1']);
        expect(rows[0].movable).toBe(true);
    });

    it('only clears the disconnect timestamp when the same Tesla identity reconnects', async () => {
        await repo.disconnectTesla('user-1');
        const login = (teslaSubject: string) => repo.upsertOnTeslaAuth({
            userId: 'user-1', teslaEmail: null, accessToken: 'a', refreshToken: 'r',
            tokenExpiresAt: 1, teslaSubject, connectionClient: 'tesla:gridsquirrel',
        });
        expect(await login('sub-2')).toBe('subject-conflict');
        expect((await readUser()).tesla_disconnected_at).toBeInstanceOf(Date);
        expect(await login('sub-1')).toBe('saved');
        expect((await readUser()).tesla_disconnected_at).toBeNull();
    });
});
