import { UserVerification } from '../user-verification';
import { readFileSync } from 'node:fs';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Client } from 'pg';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('../db', async importOriginal => ({ ...await importOriginal<typeof import('../db')>(), pool: { query, connect } }));
vi.mock('@/lib/db', async importOriginal => ({ ...await importOriginal<typeof import('../db')>(), pool: { query, connect } }));
const createTeslaClientForUser = vi.hoisted(() => vi.fn());
vi.mock('../tesla-client-factory', () => ({ createTeslaClientForUser }));

import { accountForConfirmedEmail, confirmEmailForAccount } from './account-for-email';
import { reconcileDueMemberships } from '../site-membership-daily';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { SiteRepo } from '../site-repo';
import { UserRepo } from '../user-repo';

// Run with npm run test:compact -- src/lib/accounts/account-for-email.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const emailMigration = readFileSync(new URL('../../../db-migrations/20261214185833_user_tesla_email.sql', import.meta.url), 'utf8');

const emailRerun = readFileSync(new URL('../../../db-migrations/20261214214706_user_tesla_email_rerun.sql', import.meta.url), 'utf8');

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
            tesla_subject text, connection_client text NOT NULL DEFAULT 'tesla:pwusage',
            webauthn_user_handle text
        )`);
        await pool.query('CREATE UNIQUE INDEX idx_user_email_lower ON "User" (LOWER(email)) WHERE email IS NOT NULL');
        await pool.query(emailMigration);
        await pool.query(`CREATE TEMP TABLE "Site" (
            id text PRIMARY KEY, user_id text, tesla_connection_user_id text, name text, utility text,
            updated timestamptz, billing_start_day integer, timezone_display_mode text,
            timezone text, installed timestamptz, fresh_history_start timestamptz,
            last_live_refresh_at bigint DEFAULT 0, last_import_at bigint DEFAULT 0, tesla_hardware_id text,
            connection_lost_at timestamptz, connection_restored_at timestamptz
        )`);
        await pool.query('CREATE TEMP TABLE "ArchiveErasure" (site_id text, hardware_digest bytea, alias_digests bytea[], verified_at timestamptz)');
        await pool.query('CREATE TEMP TABLE "SiteMember" (site_id text, user_id text, tesla_energy_site_id text, access_suspended_at timestamptz, last_seen_in_tesla_at timestamptz DEFAULT now(), PRIMARY KEY (site_id, user_id))');
        await pool.query('CREATE TEMP TABLE "TrmnlInstallation" (site_id text, installed_by_user_id text)');
        await pool.query('CREATE TEMP TABLE "Passkey" (id text PRIMARY KEY, user_id text, public_key bytea)');
        for (const [table, column] of [['HomeMembership', 'account_id'], ['HomeMembershipRemoval', 'account_id'],
            ['OAuthGrant', 'user_id'],
            ['SiteCalendarSubscription', 'created_by_user_id'], ['BatteryHoldActivity', 'user_id']]) {
            await pool.query(`CREATE TEMP TABLE "${table}" (id serial PRIMARY KEY, ${column} text)`);
        }
        await pool.query('CREATE TEMP TABLE "EnergyDayArchive" (site_id text, day_start timestamptz, status text, last_timestamp timestamptz)');
        await pool.query(`CREATE TEMP TABLE "BatteryHold" (
            id integer PRIMARY KEY, site_id text, status text, safety_expires_at timestamptz,
            processing_expires_at timestamptz, restore_reason text, restored_at timestamptz
        )`);
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
        // The fold's transaction runs on the one client, so the temp tables stay visible to it.
        connect.mockImplementation(async () => ({ query: (sql: string, values?: unknown[]) => pool.query(sql, values), release: () => undefined }));
    });
    afterAll(async () => { await pool?.end(); });
    beforeEach(async () => {
        vi.clearAllMocks();
        await pool.query(`TRUNCATE "User", "Site", "SiteMember", "TrmnlInstallation", "EnergyDayArchive", "BatteryHold", "Passkey"`);
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });

    it('a confirmed address signs in to its account', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'me@example.com', now())`);
        expect(await accountForConfirmedEmail('ME@example.com')).toEqual({ userId: 'u1', match: 'confirmed_email' });
    });

    it('reports an inactive confirmed owner before considering Tesla matches', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at, is_active) VALUES ('u1', 'me@example.com', now(), false)`);
        await pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('u2', 'me@example.com')`);
        expect(await accountForConfirmedEmail('me@example.com')).toEqual({ userId: 'u1', match: 'inactive' });
        expect((await accountOf('u2'))?.email).toBeNull();
    });

    it('an address equal to an account\'s tesla_email signs in to that account and confirms it there', async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('u1', 'tesla@example.com')`);
        expect(await accountForConfirmedEmail('Tesla@Example.com')).toEqual({ userId: 'u1', match: 'tesla_email' });
        expect(await accountOf('u1')).toMatchObject({ email: 'tesla@example.com', tesla_email: 'tesla@example.com', is_active: true });
        expect((await accountOf('u1'))?.email_verified_at).not.toBeNull();
    });

    it('claims a Tesla account even if an older deployment wrote an unverified email', async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_email, email) VALUES ('u1', 'Tesla@example.com', 'Tesla@example.com')`);
        expect(await accountForConfirmedEmail('tesla@example.com')).toEqual({ userId: 'u1', match: 'tesla_email' });
        expect(await accountOf('u1')).toMatchObject({ email: 'tesla@example.com', email_verified_at: expect.any(Date) });
    });

    it('refuses an inactive Tesla match without confirming it or creating a second account', async () => {
        await pool.query(`INSERT INTO "User" (id, tesla_email, is_active) VALUES ('u1', 'Tesla@example.com', false)`);
        expect(await accountForConfirmedEmail('tesla@example.com')).toEqual({ userId: 'u1', match: 'inactive' });
        expect(await accountOf('u1')).toMatchObject({ email: null, email_verified_at: null });
        expect((await pool.query('SELECT id FROM "User"')).rows).toEqual([{ id: 'u1' }]);
    });

    it('repairs legacy writes once and preserves known Tesla and confirmed addresses on rerun', async () => {
        await pool.query(`INSERT INTO "User" (id, email, tesla_email, email_verified_at) VALUES
            ('legacy', 'legacy@example.com', NULL, NULL),
            ('both', 'stale@example.com', 'known@example.com', NULL),
            ('confirmed', 'confirmed@example.com', NULL, now())`);
        await pool.query(emailRerun);
        await pool.query(emailRerun);
        expect(await accountOf('legacy')).toMatchObject({ email: null, tesla_email: 'legacy@example.com' });
        expect(await accountOf('both')).toMatchObject({ email: null, tesla_email: 'known@example.com' });
        expect(await accountOf('confirmed')).toMatchObject({ email: 'confirmed@example.com', tesla_email: null });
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
        // Both calls look up the address before either inserts, so the second insert hits 23505
        // and the retry must find the first call's account. The barrier holds each INSERT until
        // both calls have reached it; the lookups are real queries on the shared client.
        const lookup = vi.spyOn(UserRepo.prototype, 'getByConfirmedEmail');
        let inserts = 0;
        let releaseInserts = (): void => {};
        const bothAtInsert = new Promise<void>(resolve => { releaseInserts = resolve; });
        query.mockImplementation(async (sql: string, values?: unknown[]) => {
            if (/^\s*INSERT INTO "User"/.test(sql)) {
                inserts++;
                if (inserts === 2) releaseInserts();
                await bothAtInsert;
            }
            return pool.query(sql, values);
        });

        const [first, second] = await Promise.all([
            accountForConfirmedEmail('race@example.com'),
            accountForConfirmedEmail('race@example.com'),
        ]);
        expect(first).toEqual({ userId: first.userId, match: 'created' });
        expect(second).toEqual({ userId: first.userId, match: 'confirmed_email' });
        expect(lookup).toHaveBeenCalledTimes(3); // two first lookups, plus the retry after 23505
        expect((await pool.query('SELECT count(*)::int AS n FROM "User" WHERE LOWER(email) = $1', ['race@example.com'])).rows[0].n).toBe(1);
    });

    it('confirmEmailForAccount refuses an address confirmed on another account', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'taken@example.com', now()), ('u2', NULL, NULL)`);
        expect(await confirmEmailForAccount('u2', 'TAKEN@example.com', 0)).toEqual({ ok: false, reason: 'email_in_use' });
        expect(await accountOf('u2')).toMatchObject({ email: null, email_verified_at: null });
    });

    describe('with the accounts switch on', () => {
        beforeEach(() => { vi.stubEnv('ACCOUNTS_SIGN_IN', 'on'); });

        it("confirming another active unclaimed account's tesla_email is refused with tesla_email_of_other_account and writes nothing", async () => {
            await pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('t1', 'tesla@example.com'), ('u2', NULL)`);
            expect(await confirmEmailForAccount('u2', 'TESLA@example.com', 0)).toEqual({ ok: false, reason: 'tesla_email_of_other_account' });
            expect(await accountOf('u2')).toMatchObject({ email: null, email_verified_at: null });
            expect(await accountOf('t1')).toMatchObject({ email: null, email_verified_at: null });
        });

        it('confirming your own tesla_email succeeds', async () => {
            await pool.query(`INSERT INTO "User" (id, tesla_email) VALUES ('t1', 'tesla@example.com')`);
            expect(await confirmEmailForAccount('t1', 'tesla@example.com', 0)).toEqual({ ok: true, previousEmail: null, folded: false });
            expect(await accountOf('t1')).toMatchObject({ email: 'tesla@example.com' });
        });

        it('confirming an address confirmed by an empty account folds that account in', async () => {
            await pool.query(`INSERT INTO "User" (id, email, email_verified_at, webauthn_user_handle) VALUES ('h', 'h@example.com', now(), 'handle-h')`);
            await pool.query(`INSERT INTO "User" (id, tesla_subject, refresh_token) VALUES ('l', 'sub-l', 'rt')`);
            await pool.query(`INSERT INTO "Passkey" (id, user_id, public_key) VALUES ('pk1', 'h', '\\x01')`);
            expect(await confirmEmailForAccount('l', 'H@example.com', 0)).toEqual({ ok: true, previousEmail: null, folded: true });
            expect(await accountOf('h')).toBeUndefined();
            expect(await accountOf('l')).toMatchObject({ email: 'h@example.com', email_verified_at: expect.any(Date) });
            expect((await pool.query('SELECT user_id FROM "Passkey" WHERE id = \'pk1\'')).rows).toEqual([{ user_id: 'l' }]);
        });

        it('a revoked session (stale session_version) folds nothing and keeps the empty account', async () => {
            await pool.query(`INSERT INTO "User" (id, email, email_verified_at, webauthn_user_handle) VALUES ('h', 'h@example.com', now(), 'handle-h')`);
            await pool.query(`INSERT INTO "User" (id, tesla_subject, refresh_token, session_version) VALUES ('l', 'sub-l', 'rt', 1)`);
            await pool.query(`INSERT INTO "Passkey" (id, user_id, public_key) VALUES ('pk1', 'h', '\\x01')`);
            await expect(confirmEmailForAccount('l', 'h@example.com', 0)).rejects.toThrow('account not found');
            expect(await accountOf('h')).toMatchObject({ email: 'h@example.com' });
            expect(await accountOf('l')).toMatchObject({ email: null });
            expect((await pool.query('SELECT user_id FROM "Passkey" WHERE id = \'pk1\'')).rows).toEqual([{ user_id: 'h' }]);
        });

        it('confirming an address confirmed by a non-empty account still returns email_in_use', async () => {
            await pool.query(`INSERT INTO "User" (id, email, email_verified_at, tesla_subject) VALUES ('h', 'h@example.com', now(), 'sub-h')`);
            await pool.query(`INSERT INTO "User" (id) VALUES ('l')`);
            expect(await confirmEmailForAccount('l', 'h@example.com', 0)).toEqual({ ok: false, reason: 'email_in_use' });
            expect(await accountOf('h')).toMatchObject({ email: 'h@example.com' });
            expect(await accountOf('l')).toMatchObject({ email: null });
        });

        it('an account that already has a confirmed email is not folded into', async () => {
            await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('h', 'h@example.com', now()), ('l', 'old@example.com', now())`);
            expect(await confirmEmailForAccount('l', 'h@example.com', 0)).toEqual({ ok: false, reason: 'email_in_use' });
            expect(await accountOf('h')).toBeDefined();
        });
    });

    it('with the accounts switch off an empty holder is not folded', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('h', 'h@example.com', now()), ('l', NULL, NULL)`);
        expect(await confirmEmailForAccount('l', 'h@example.com', 0)).toEqual({ ok: false, reason: 'email_in_use' });
        expect(await accountOf('h')).toBeDefined();
    });

    it('rejects an email change if global sign-out won the account lock', async () => {
        await pool.query(`INSERT INTO "User" (id, email, session_version) VALUES ('u1', 'old@example.com', 1)`);
        await expect(confirmEmailForAccount('u1', 'new@example.com', 0)).rejects.toThrow('account not found');
        expect(await accountOf('u1')).toMatchObject({ email: 'old@example.com' });
        expect(await confirmEmailForAccount('u1', 'new@example.com', 1)).toMatchObject({ ok: true });
    });

    it('a deactivated account cannot finish an email change', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at, is_active) VALUES ('u1', 'old@example.com', now(), false)`);
        await expect(confirmEmailForAccount('u1', 'new@example.com', 0)).rejects.toThrow('account not found');
        expect(await accountOf('u1')).toMatchObject({ email: 'old@example.com' });
    });

    it('an unverified previous address is never returned for a change notice', async () => {
        await pool.query(`INSERT INTO "User" (id, email) VALUES ('u1', 'unverified@example.com')`);
        expect(await confirmEmailForAccount('u1', 'new@example.com', 0)).toEqual({ ok: true, previousEmail: null, folded: false });
        expect(await accountOf('u1')).toMatchObject({ email: 'new@example.com', email_verified_at: expect.any(Date) });
    });

    it('confirmEmailForAccount sets the confirmed email and returns the one it replaced', async () => {
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at) VALUES ('u1', 'old@example.com', now())`);
        expect(await confirmEmailForAccount('u1', 'New@Example.com', 0)).toEqual({ ok: true, previousEmail: 'old@example.com', folded: false });
        expect(await accountOf('u1')).toMatchObject({ email: 'new@example.com' });
        expect((await accountOf('u1'))?.email_verified_at).not.toBeNull();
    });

    it('getAllUsers lists email-only accounts for the admin dashboard', async () => {
        await pool.query(`INSERT INTO "User" (id, refresh_token, auth_status) VALUES ('u1', 'refresh-u1', 'active')`);
        const { userId: solo } = await accountForConfirmedEmail('solo@example.com');
        const accounts = await new UserRepo().getAllUsers();
        expect(accounts.map(account => account.id).sort()).toEqual(['u1', solo].sort());
        expect(accounts.find(account => account.id === solo)).toMatchObject({ email: 'solo@example.com', has_refresh_token: false });
    });

    it('check-users skips an email-only account, and still counts token-cleared Tesla accounts as before', async () => {
        const { userId: solo } = await accountForConfirmedEmail('solo@example.com');
        await pool.query(`INSERT INTO "User" (id, tesla_email, auth_status) VALUES ('cleared', 'cleared@example.com', 'active')`);
        await pool.query(`INSERT INTO "User" (id, tesla_subject, auth_status) VALUES ('revoked', 'sub-revoked', 'revoked')`);
        const verify = vi.spyOn(UserVerification.prototype, 'verifyUserStatus').mockResolvedValue({ status: 'active' });

        const summary = await new UserVerification().verifyAllUserStatuses();

        expect(verify.mock.calls.map(call => call[0].id)).toEqual(['cleared']);
        expect(verify.mock.calls.map(call => call[0].id)).not.toContain(solo);
        expect(summary).toEqual({ total: 3, skipped: 1, active: 1, inactive: 1, errors: 0, awaitingReconnect: 1 });
        expect(await accountOf(solo)).toMatchObject({ email: 'solo@example.com', is_active: true });
    });

    it('token-less accounts are never selected by the membership, Battery Saver and history-import queries', async () => {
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
        // Membership: the reconcile picks only accounts with a token.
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
