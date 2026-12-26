import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { connect, query } = vi.hoisted(() => ({ connect: vi.fn(), query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { connect, query } }));
import { foldEmptyAccount, getConnectAccountSummary } from './account-fold';

// Run with npm run test:compact -- src/lib/accounts/account-fold.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migration = readFileSync(new URL('../../../db-migrations/20261214194121_passkeys.sql', import.meta.url), 'utf8');

const SCHEMA = 'account_fold_test';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('account fold against PostgreSQL', () => {
    let pool: Pool;

    beforeAll(async () => {
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439, database: 'postgres',
            user: process.env.USER, max: 4, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await pool.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
        }
        await pool.query('CREATE TABLE "RevokedWebSession" (id text PRIMARY KEY, expires_at timestamptz)');
        await pool.query(`CREATE TABLE "User" (id text PRIMARY KEY, email text, email_verified_at timestamptz,
            is_active boolean DEFAULT true, tesla_subject text, refresh_token text, session_version integer NOT NULL DEFAULT 0, roles text[])`);
        await pool.query('CREATE UNIQUE INDEX idx_user_email_lower ON "User" (LOWER(email)) WHERE email IS NOT NULL');
        await pool.query(`CREATE TABLE "Site" (id text PRIMARY KEY, user_id text REFERENCES "User"(id))`);
        for (const [table, column] of [['HomeMembership', 'account_id'], ['HomeMembershipRemoval', 'account_id'],
            ['SiteMember', 'user_id'], ['OAuthGrant', 'user_id'],
            ['TrmnlInstallation', 'installed_by_user_id'], ['SiteCalendarSubscription', 'created_by_user_id'],
            ['BatteryHoldActivity', 'user_id']]) {
            await pool.query(`CREATE TABLE "${table}" (id serial PRIMARY KEY, ${column} text REFERENCES "User"(id))`);
        }
        await pool.query(migration);
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query('TRUNCATE "User" CASCADE');
        // h = email-only account from an email sign-in; l = Tesla account with no confirmed email.
        await pool.query(`INSERT INTO "User" (id, email, email_verified_at, webauthn_user_handle) VALUES ('h', 'h@example.com', now(), 'handle-h')`);
        await pool.query(`INSERT INTO "User" (id, tesla_subject, refresh_token) VALUES ('l', 'sub-l', 'rt')`);
        await pool.query(`INSERT INTO "Passkey" (id, user_id, public_key, counter, backed_up) VALUES ('pk1', 'h', '\\x01', 0, false)`);
    });

    const snapshot = async () => ({
        users: (await pool.query('SELECT * FROM "User" ORDER BY id')).rows,
        passkeys: (await pool.query('SELECT id, user_id FROM "Passkey" ORDER BY id')).rows,
    });

    it.each(['HomeMembership', 'HomeMembershipRemoval'])('keeps an account with %s even without a mapping', async table => {
        expect((await getConnectAccountSummary('h'))?.isEmpty).toBe(true);
        await pool.query(`INSERT INTO "${table}" (account_id) VALUES ('h')`);
        const before = await snapshot();
        expect((await getConnectAccountSummary('h'))?.isEmpty).toBe(false);
        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'not_empty' });
        expect(await snapshot()).toEqual(before);
    });

    it('rechecks membership after waiting for a concurrent invitation acceptance', async () => {
        const invite = await pool.connect();
        try {
            await invite.query('BEGIN');
            await invite.query(`INSERT INTO "HomeMembership" (account_id) VALUES ('h')`);
            expect((await getConnectAccountSummary('h'))?.isEmpty).toBe(true);
            const fold = foldEmptyAccount({ from: 'h', into: 'l' });
            // Wait until the fold is blocked by the membership FK's key-share lock.
            await vi.waitFor(async () => {
                const blocked = await invite.query(`SELECT FROM pg_stat_activity
                    WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))`);
                expect(blocked.rowCount).toBeGreaterThan(0);
            });
            await invite.query('COMMIT');
            expect(await fold).toEqual({ ok: false, reason: 'not_empty' });
            expect((await getConnectAccountSummary('h'))?.isEmpty).toBe(false);
        } finally {
            await invite.query('ROLLBACK');
            invite.release();
        }
    });

    it('summary reports empty for an email-only account and not empty once it has a SiteMember row', async () => {
        expect(await getConnectAccountSummary('h')).toEqual({
            id: 'h', isActive: true, confirmedEmail: 'h@example.com', isEmpty: true });
        expect(await getConnectAccountSummary('l')).toMatchObject({ isEmpty: false, confirmedEmail: null });
        expect(await getConnectAccountSummary('nobody')).toBeNull();

        await pool.query(`INSERT INTO "SiteMember" (user_id) VALUES ('h')`);
        expect(await getConnectAccountSummary('h')).toMatchObject({ isEmpty: false });
    });

    it('fold moves email, email_verified_at, webauthn_user_handle and passkeys onto the target and deletes the source', async () => {
        const before = (await pool.query('SELECT email_verified_at FROM "User" WHERE id = \'h\'')).rows[0].email_verified_at;

        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toMatchObject({ ok: true });

        const { rows } = await pool.query('SELECT * FROM "User"');
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ id: 'l', email: 'h@example.com', webauthn_user_handle: 'handle-h', tesla_subject: 'sub-l' });
        expect(rows[0].email_verified_at).toEqual(before);
        expect((await pool.query('SELECT id, user_id FROM "Passkey"')).rows).toEqual([{ id: 'pk1', user_id: 'l' }]);
    });

    it("fold refuses 'not_empty' when the source gained a SiteMember row, and changes nothing", async () => {
        await pool.query(`INSERT INTO "SiteMember" (user_id) VALUES ('h')`);
        const before = await snapshot();

        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'not_empty' });
        expect(await snapshot()).toEqual(before);
    });

    it("an admin account is never empty, so it is never folded away", async () => {
        await pool.query(`UPDATE "User" SET roles = ARRAY['admin'] WHERE id = 'h'`);
        expect(await getConnectAccountSummary('h')).toMatchObject({ isEmpty: false });
        const before = await snapshot();
        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'not_empty' });
        expect(await snapshot()).toEqual(before);
    });

    it("fold refuses 'claimed' when the target has a confirmed email, and changes nothing", async () => {
        await pool.query(`UPDATE "User" SET email = 'l@example.com', email_verified_at = now() WHERE id = 'l'`);
        const before = await snapshot();

        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'claimed' });
        expect(await snapshot()).toEqual(before);
    });

    it("fold refuses 'inactive' when either account is inactive", async () => {
        await pool.query(`UPDATE "User" SET is_active = false WHERE id = 'l'`);
        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'inactive' });
        await pool.query(`UPDATE "User" SET is_active = true WHERE id = 'l'`);
        await pool.query(`UPDATE "User" SET is_active = false WHERE id = 'h'`);
        const before = await snapshot();

        expect(await foldEmptyAccount({ from: 'h', into: 'l' })).toEqual({ ok: false, reason: 'inactive' });
        expect(await snapshot()).toEqual(before);
    });

    it('keeps both accounts unchanged when the source signed out locally', async () => {
        const sourceSession = { sessionId: 'fold-session', originalIat: Math.floor(Date.now() / 1000) };
        const { revokeSession } = await import('../session-revocation-repo');
        await revokeSession(sourceSession.sessionId, sourceSession.originalIat);
        const before = await snapshot();
        expect(await foldEmptyAccount({ from: 'h', into: 'l', sourceSession })).toEqual({ ok: false, reason: 'stale_session' });
        expect(await snapshot()).toEqual(before);
    });

    it("refuses 'stale_session' when the target's session_version moved on, and changes nothing", async () => {
        await pool.query(`UPDATE "User" SET session_version = 2 WHERE id = 'l'`);
        const before = await snapshot();

        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedIntoSessionVersion: 1 })).toEqual({ ok: false, reason: 'stale_session' });
        expect(await snapshot()).toEqual(before);
        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedIntoSessionVersion: 2 })).toEqual({ ok: true, targetSessionVersion: 2 });
    });

    it("refuses 'stale_session' when the source's session_version moved on (sign out everywhere mid-connect)", async () => {
        await pool.query(`UPDATE "User" SET session_version = 3 WHERE id = 'h'`);
        const before = await snapshot();
        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedFromSessionVersion: 2 })).toEqual({ ok: false, reason: 'stale_session' });
        expect(await snapshot()).toEqual(before);
        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedFromSessionVersion: 3 })).toMatchObject({ ok: true });
    });

    it("refuses 'email_changed' when the source no longer holds the expected address, and changes nothing", async () => {
        await pool.query(`UPDATE "User" SET email = 'moved@example.com' WHERE id = 'h'`);
        const before = await snapshot();
        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedFromEmail: 'h@example.com' })).toEqual({ ok: false, reason: 'email_changed' });
        expect(await snapshot()).toEqual(before);
        // Case and surrounding spaces do not count as a change.
        expect(await foldEmptyAccount({ from: 'h', into: 'l', expectedFromEmail: ' MOVED@example.com ' })).toMatchObject({ ok: true });
    });

    it("refuses 'missing' when either account does not exist", async () => {
        expect(await foldEmptyAccount({ from: 'gone', into: 'l' })).toEqual({ ok: false, reason: 'missing' });
        expect(await foldEmptyAccount({ from: 'h', into: 'gone' })).toEqual({ ok: false, reason: 'missing' });
    });

    it("two concurrent folds of the same source: one ok, the other 'missing', and the target holds the email once", async () => {
        const results = await Promise.all([foldEmptyAccount({ from: 'h', into: 'l' }), foldEmptyAccount({ from: 'h', into: 'l' })]);

        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, reason: 'missing' });
        const { rows } = await pool.query(`SELECT id FROM "User" WHERE LOWER(email) = 'h@example.com'`);
        expect(rows).toEqual([{ id: 'l' }]);
    });
});
