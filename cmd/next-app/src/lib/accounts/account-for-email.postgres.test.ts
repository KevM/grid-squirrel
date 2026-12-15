import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('../db', async importOriginal => ({ ...await importOriginal<typeof import('../db')>(), pool: { query } }));
const createTeslaClientForUser = vi.hoisted(() => vi.fn());
vi.mock('../tesla-client-factory', () => ({ createTeslaClientForUser }));

import { accountForConfirmedEmail, confirmEmailForAccount } from './account-for-email';
import { reconcileDueMemberships } from '../site-membership-daily';
import { BatteryHoldRepo } from '../battery-hold-repo';
import { SiteRepo } from '../site-repo';
import { UserRepo } from '../user-repo';

// Run with npm run test:compact -- src/lib/accounts/account-for-email.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const emailMigration = readFileSync(new URL('../../../db-migrations/20261214185833_user_tesla_email.sql', import.meta.url), 'utf8');

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('account for a confirmed address against PostgreSQL', () => {
    // One client, not a pool: a unique violation must not drop the temp tables.
    let pool: Client;

    const accountOf = async (id: string) => (await pool.query(
        'SELECT id, email, tesla_email, email_verified_at, is_active FROM "User" WHERE id = $1', [id],
    )).rows[0] as { id: string; email: string | null; tesla_email: string | null; email_verified_at: Date | null; is_active: boolean } | undefined;

    beforeAll(async () => {
        pool = new Client({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439,
            database: 'postgres', user: process.env.USER });
        await pool.connect();
        // The "User" columns the account lookups, writes and Tesla selectors read.
        await pool.query(`CREATE TEMP TABLE "User" (
            id text PRIMARY KEY, email text, access_token text, refresh_token text, refresh_token_fp text,
            token_expires_at bigint, auth_status text, is_active boolean DEFAULT true,
            fleet_api_base_url text, roles text[] NOT NULL DEFAULT '{}'::text[],
            session_version integer NOT NULL DEFAULT 0, tesla_credential_generation integer NOT NULL DEFAULT 0,
            tesla_refresh_state text DEFAULT 'ready', tesla_refresh_attempt_id text,
            tesla_refresh_retry_after bigint DEFAULT 0, is_refreshing integer DEFAULT 0,
            refresh_lock_expires bigint DEFAULT 0, tesla_refresh_started_at bigint,
            created_at timestamptz DEFAULT now(), last_checked_at timestamptz,
            auth_lost_at timestamptz, auth_restored_at timestamptz,
            memberships_checked_at timestamptz, memberships_attempted_at timestamptz,
            tesla_subject text, connection_client text NOT NULL DEFAULT 'tesla:pwusage'
        )`);
        await pool.query('CREATE UNIQUE INDEX idx_user_email_lower ON "User" (LOWER(email)) WHERE email IS NOT NULL');
        await pool.query(emailMigration);
        await pool.query(`CREATE TEMP TABLE "Site" (
            id text PRIMARY KEY, user_id text, tesla_connection_user_id text, name text, utility text,
            updated timestamptz, billing_start_day integer, timezone_display_mode text,
            timezone text, installed timestamptz,
            last_live_refresh_at bigint DEFAULT 0, last_import_at bigint DEFAULT 0, tesla_hardware_id text,
            connection_lost_at timestamptz, connection_restored_at timestamptz
        )`);
        await pool.query('CREATE TEMP TABLE "SiteMember" (site_id text, user_id text, tesla_energy_site_id text, last_seen_in_tesla_at timestamptz DEFAULT now(), PRIMARY KEY (site_id, user_id))');
        await pool.query('CREATE TEMP TABLE "TrmnlInstallation" (site_id text)');
        await pool.query('CREATE TEMP TABLE "EnergyDayArchive" (site_id text, day_start timestamptz, status text, last_timestamp timestamptz)');
        await pool.query(`CREATE TEMP TABLE "BatteryHold" (
            id integer PRIMARY KEY, site_id text, status text, safety_expires_at timestamptz,
            processing_expires_at timestamptz, restore_reason text, restored_at timestamptz
        )`);
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => { await pool?.end(); });
    beforeEach(async () => {
        vi.clearAllMocks();
        await pool.query(`TRUNCATE "User", "Site", "SiteMember", "TrmnlInstallation", "EnergyDayArchive", "BatteryHold"`);
    });
    afterEach(() => { vi.unstubAllEnvs(); });

    it('a confirmed address signs in to its account', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'me@example.com', now())`);
        expect(await accountForConfirmedEmail('ME@example.com')).toEqual({ userId: 'u1', match: 'confirmed_email' });
    });

    it('an address equal to an account\'s tesla_email signs in to that account and confirms it there', async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('u1', 'tesla@example.com')`);
        expect(await accountForConfirmedEmail('Tesla@Example.com')).toEqual({ userId: 'u1', match: 'tesla_email' });
        expect(await accountOf('u1')).toMatchObject({ email: 'tesla@example.com', tesla_email: 'tesla@example.com', is_active: true });
        expect((await accountOf('u1'))?.email_verified_at).not.toBeNull();
    });

    it('a tesla_email match on an account that already has a different confirmed email creates a new account', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at, tesla_email) VALUES ('u1', 'other@example.com', now(), 'tesla@example.com')`);
        const result = await accountForConfirmedEmail('tesla@example.com');
        expect(result.match).toBe('created');
        expect(result.userId).not.toBe('u1');
        expect(await accountOf('u1')).toMatchObject({ email: 'other@example.com', tesla_email: 'tesla@example.com' });
    });

    it('an unknown address creates an active account with a generated id and no sites', async () => {
        const result = await accountForConfirmedEmail('new@example.com');
        expect(result.match).toBe('created');
        expect(result.userId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
        expect(await accountOf(result.userId)).toMatchObject({ email: 'new@example.com', tesla_email: null, is_active: true });
        expect((await accountOf(result.userId))?.email_verified_at).not.toBeNull();
        expect((await pool.query('SELECT count(*)::int AS n FROM "Site" WHERE user_id = $1', [result.userId])).rows[0].n).toBe(0);
    });

    it('two concurrent calls for one new address return the same userId', async () => {
        const [first, second] = await Promise.all([
            accountForConfirmedEmail('race@example.com'),
            accountForConfirmedEmail('race@example.com'),
        ]);
        expect(second.userId).toBe(first.userId);
        expect((await pool.query('SELECT count(*)::int AS n FROM "User" WHERE LOWER(email) = $1', ['race@example.com'])).rows[0].n).toBe(1);
    });

    it('confirmEmailForAccount refuses an address confirmed on another account', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'taken@example.com', now()), ('u2', NULL, NULL)`);
        expect(await confirmEmailForAccount('u2', 'TAKEN@example.com')).toEqual({ ok: false, reason: 'email_in_use' });
        expect(await accountOf('u2')).toMatchObject({ email: null, email_verified_at: null });
    });

    it('confirmEmailForAccount sets the confirmed email and returns the one it replaced', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'old@example.com', now())`);
        expect(await confirmEmailForAccount('u1', 'New@Example.com')).toEqual({ ok: true, previousEmail: 'old@example.com' });
        expect(await accountOf('u1')).toMatchObject({ email: 'new@example.com' });
        expect((await accountOf('u1'))?.email_verified_at).not.toBeNull();
    });

    it('token-less accounts are never selected by the refresh, membership, Battery Saver and history-import queries', async () => {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        await pool.query(`INSERT INTO "User" (id, refresh_token, access_token, auth_status) VALUES ('u1', 'refresh-u1', 'access-u1', 'active')`);
        await pool.query(`INSERT INTO "Site" (id, user_id, tesla_connection_user_id, timezone, installed, last_live_refresh_at, tesla_hardware_id)
            VALUES ('site-1', 'u1', 'u1', 'UTC', now(), $1, 'hw-1'), ('site-2', 'u1', 'u1', 'UTC', now(), $1, NULL)`, [Date.now()]);
        await pool.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ('site-1', 'u1', 'energy-1'), ('site-2', 'u1', 'energy-2')`);
        createTeslaClientForUser.mockResolvedValue(null);
        const { userId: emailOnlyId } = await accountForConfirmedEmail('solo@example.com');
        // A hold on a site whose only member is the token-less account: no usable member, so it retires.
        await pool.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ('site-3', $1, 'energy-3')`, [emailOnlyId]);
        await pool.query(`INSERT INTO "BatteryHold" (id, site_id, status, safety_expires_at) VALUES (1, 'site-3', 'active', now() - interval '1 hour')`);

        // The orphan purge needs pool.connect(), which this single-client test pool lacks; it is not under test here.
        vi.spyOn(SiteRepo.prototype, 'purgeOrphanedSites').mockResolvedValue([]);
        // Refresh and membership: check-users' account list and the membership reconcile.
        const accounts = await new UserRepo().getAllUsers();
        expect(accounts.map(account => account.id)).toEqual(['u1']);
        await reconcileDueMemberships(Date.now() + 60_000);
        expect(createTeslaClientForUser.mock.calls.map(call => call[0])).toEqual(['u1']);

        // Battery Saver: an expired hold whose only member has no token is retired.
        expect(await new BatteryHoldRepo().retireUnrestorableHold(1)).toBe(true);

        // History import: the gap heal picks the token account's site only.
        const healed = await new SiteRepo().getSitesForGapHeal(Date.now() - 60_000, 0);
        expect(healed.map(site => site.id)).toEqual(['site-1', 'site-2']);
        await pool.query(`UPDATE "Site" SET user_id = $1, tesla_connection_user_id = $1 WHERE id = 'site-2'`, [emailOnlyId]);
        expect((await new SiteRepo().getSitesForGapHeal(Date.now() - 60_000, 0)).map(site => site.id)).toEqual(['site-1']);
    });
});
