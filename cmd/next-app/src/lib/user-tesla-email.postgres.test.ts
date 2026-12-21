import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('./db', async importOriginal => ({ ...await importOriginal<typeof import('./db')>(), pool: { query } }));
const syncLogin = vi.hoisted(() => vi.fn());
vi.mock('./site-membership-service', () => ({ SiteMembershipService: class { syncLogin = syncLogin; } }));

import { TeslaAuthService, type TeslaCallbackParams } from './tesla-auth-service';
import { UserRepo } from './user-repo';
import type { SiteRepo } from './site-repo';
import type { TeslaClient } from './tesla-client';

// Run with npm run test:compact -- src/lib/user-tesla-email.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migration = readFileSync(new URL('../../db-migrations/20261214185833_user_tesla_email.sql', import.meta.url), 'utf8');

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('User.tesla_email against PostgreSQL', () => {
    // One client, not a pool: a unique violation must not drop the temp tables.
    let pool: Client;
    const params: TeslaCallbackParams = {
        code: 'code', state: 'state', savedState: 'state', savedNonce: 'nonce', callbackUrl: 'http://localhost/cb',
    };
    const siteRepo = { pausedSiteIds: async () => [], assignSiteToUser: vi.fn(), removeSitesMissingFromTesla: vi.fn() };
    const importer = { ensureSite: vi.fn() };

    /** A verified Tesla login for `sub` whose profile email is `email`. */
    const login = (sub: string, email: string) => new TeslaAuthService({
        userRepo: new UserRepo(),
        siteRepo: siteRepo as unknown as SiteRepo,
        teslaClientCreator: () => ({
            resolveRegion: vi.fn(),
            getBaseUrl: () => 'https://fleet-api.prd.na.vn.cloud.tesla.com',
            getUserInfo: async () => ({ email }),
            getProducts: async () => [{ energy_site_id: 98765, resource_type: 'battery' }],
        }) as unknown as TeslaClient,
        importerCreator: () => importer,
        tokenExchange: async () => ({ id_token: 'id', access_token: `access-${sub}`, refresh_token: `refresh-${sub}`, expires_in: 3600 }),
        verifyIdToken: async (): Promise<{ nonce: string; sub: string; email: string }> => ({ nonce: 'nonce', sub, email }),
    }).handleTeslaCallback(params);

    const emails = async () => (await pool.query(
        'SELECT id, email, tesla_email, email_verified_at FROM "User" ORDER BY id',
    )).rows as Array<{ id: string; email: string | null; tesla_email: string | null; email_verified_at: Date | null }>;

    beforeAll(async () => {
        pool = new Client({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439,
            database: 'postgres', user: process.env.USER });
        await pool.connect();
        // The "User" columns before this migration (and those Tesla login writes).
        await pool.query(`CREATE TEMP TABLE "User" (
            id text PRIMARY KEY, email text, access_token text, refresh_token text, refresh_token_fp text,
            token_expires_at bigint, auth_status text DEFAULT 'active', is_active boolean DEFAULT true,
            fleet_api_base_url text, roles text[] NOT NULL DEFAULT '{}'::text[],
            session_version integer NOT NULL DEFAULT 0, tesla_credential_generation integer NOT NULL DEFAULT 0,
            tesla_refresh_state text DEFAULT 'ready', tesla_refresh_attempt_id text,
            tesla_refresh_retry_after bigint DEFAULT 0, is_refreshing integer DEFAULT 0,
            refresh_lock_expires bigint DEFAULT 0, created_at timestamptz DEFAULT now(),
            tesla_disconnected_at timestamptz, tesla_subject text, connection_client text NOT NULL DEFAULT 'tesla:pwusage'
        )`);
        await pool.query('CREATE UNIQUE INDEX idx_user_email_lower ON "User" (LOWER(email)) WHERE email IS NOT NULL');
        await pool.query('CREATE TEMP TABLE "SiteMember" (site_id text, user_id text, role text, PRIMARY KEY (site_id, user_id))');
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => { await pool?.end(); });
    beforeEach(async () => {
        vi.clearAllMocks();
        await pool.query('DROP INDEX IF EXISTS idx_user_tesla_email_lower');
        await pool.query('ALTER TABLE "User" DROP COLUMN IF EXISTS tesla_email, DROP COLUMN IF EXISTS email_verified_at');
        await pool.query('TRUNCATE "User"');
        await pool.query('TRUNCATE "SiteMember"');
    });

    it('migration moves an unconfirmed email to tesla_email and leaves email null', async () => {
        await pool.query(`INSERT INTO "User" (id, email) VALUES ('u1', 'tesla@example.com'), ('u2', NULL)`);
        await pool.query(migration);
        expect(await emails()).toEqual([
            { id: 'u1', email: null, tesla_email: 'tesla@example.com', email_verified_at: null },
            { id: 'u2', email: null, tesla_email: null, email_verified_at: null },
        ]);
    });

    it('running the migration twice changes nothing', async () => {
        await pool.query(`INSERT INTO "User" (id, email) VALUES ('u1', 'tesla@example.com')`);
        await pool.query(migration);
        const once = await emails();
        await pool.query(migration);
        expect(await emails()).toEqual(once);
    });

    it('a Tesla sign-in stores the profile email in tesla_email only', async () => {
        await pool.query(migration);
        expect(await login('sub-1', 'Profile@Example.com')).toMatchObject({ status: 'success', userId: 'sub-1' });
        expect(await emails()).toEqual([
            { id: 'sub-1', email: null, tesla_email: 'Profile@Example.com', email_verified_at: null },
        ]);
    });

    it('clears an unverified email left by an older Tesla sign-in', async () => {
        await pool.query(migration);
        await pool.query(`INSERT INTO "User" (id, tesla_subject, email) VALUES ('sub-1', 'sub-1', 'old@example.com')`);
        expect(await login('sub-1', 'new@example.com')).toMatchObject({ status: 'success', userId: 'sub-1' });
        expect(await emails()).toEqual([
            { id: 'sub-1', email: null, tesla_email: 'new@example.com', email_verified_at: null },
        ]);
    });

    it('a Tesla sign-in never changes a confirmed User.email', async () => {
        await pool.query(migration);
        await pool.query(`INSERT INTO "User" (id, tesla_subject, email, email_verified_at) VALUES ('sub-1', 'sub-1', 'me@example.com', now())`);
        expect(await login('sub-1', 'other@example.com')).toMatchObject({ status: 'success', userId: 'sub-1' });
        const [row] = await emails();
        expect(row).toMatchObject({ email: 'me@example.com', tesla_email: 'other@example.com' });
        expect(row.email_verified_at).not.toBeNull();
    });

    it('the email-uniqueness conflict still fires on tesla_email', async () => {
        await pool.query(migration);
        await pool.query(`INSERT INTO "User" (id, tesla_subject, tesla_email) VALUES ('sub-a', 'sub-a', 'shared@example.com')`);
        expect(await login('sub-b', 'SHARED@example.com')).toEqual({ status: 'identity-conflict' });
        expect((await emails()).map(row => row.id)).toEqual(['sub-a']);
        await expect(pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('sub-c', 'Shared@Example.com')`))
            .rejects.toMatchObject({ code: '23505' });
    });

    it('getByConfirmedEmail ignores an unverified email', async () => {
        await pool.query(migration);
        await pool.query(`INSERT INTO "User" (id, email) VALUES ('u1', 'typed@example.com')`);
        expect(await new UserRepo().getByConfirmedEmail('typed@example.com')).toBeNull();
        await pool.query(`UPDATE "User" SET email_verified_at = now() WHERE id = 'u1'`);
        expect((await new UserRepo().getByConfirmedEmail('TYPED@example.com'))?.id).toBe('u1');
    });
});
