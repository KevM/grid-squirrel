import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { Client } from 'pg';

const local = vi.hoisted(() => ({ client: undefined as unknown as import('pg').Client, sites: [{ id: 'site-1' }] as { id: string }[] }));
vi.mock('@/lib/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/db')>(),
    pool: { query: (sql: string, values?: unknown[]) => local.client.query(sql, values) },
}));
// Site membership is not under test: the account keeps its one site throughout.
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSitesForUser = async () => local.sites; } }));

import { POST as exchangeSession } from './route';
import { createCodeChallenge, createMobileLoginHandoff } from '@/lib/mobile-login-handoff';
import { verifySiteToken } from '@/lib/auth-jwt';
import { UserRepo } from '@/lib/user-repo';

interface Attempt { attemptId: string; code: string; verifier: string; state: string }

// Run with npm run test:compact -- src/app/api/mobile/session/session-revocation-postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('mobile handoff revocation against PostgreSQL', () => {
    /** The native app's half of a login: PKCE material, then the callback's handoff. */
    const startLogin = async (continuation?: { sessionId: string; originalIat: number }): Promise<Attempt> => {
        const verifier = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
        const state = 'S'.repeat(32);
        const { code, attemptId } = await createMobileLoginHandoff({
            attemptId: randomUUID(), codeChallenge: createCodeChallenge(verifier), appState: state, continuation,
            userId: 'user-1', siteIds: ['site-1'], roles: ['user'],
        });
        return { attemptId, code, verifier, state };
    };
    const exchange = (attempt: Attempt) => exchangeSession(new NextRequest('https://pwusage.test/api/mobile/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(attempt),
    }));
    const issuedCookie = (response: Response) => response.headers.getSetCookie()
        .find(cookie => cookie.startsWith('site_auth='))?.split(';', 1)[0].slice('site_auth='.length) ?? '';
    it('keeps the original session identity and rejects a pending handoff after local logout', async () => {
        const identity = { sessionId: randomUUID(), originalIat: Math.floor(Date.now() / 1000) - 86400 };
        const response = await exchange(await startLogin(identity));
        expect(verifySiteToken(issuedCookie(response))).toMatchObject({ sid: identity.sessionId, orig_iat: identity.originalIat });
        const pending = await startLogin(identity);
        const { revokeSession } = await import('@/lib/session-revocation-repo');
        await revokeSession(identity.sessionId, identity.originalIat);
        expect((await exchange(pending)).status).toBe(401);
    });

    it('refuses to restart the absolute session clock', async () => {
        const attempt = await startLogin({ sessionId: randomUUID(), originalIat: Math.floor(Date.now() / 1000) - 90 * 86400 });
        expect((await exchange(attempt)).status).toBe(401);
    });

    const signOutEverywhere = () => new UserRepo().signOutEverywhere('user-1');

    beforeAll(async () => {
        local.client = new Client({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439,
            database: 'postgres', user: process.env.USER });
        await local.client.connect();
        // The Supabase roles the migrations revoke from and grant to.
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await local.client.query(`DO $$ BEGIN CREATE ROLE ${role}; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
        }
        await local.client.query('DROP TABLE IF EXISTS "MobileLoginHandoff"');
        await local.client.query(await readFile('db-migrations/20260923181812_add_mobile_login_handoff.sql', 'utf8'));
        // A handoff written by the code before this deploy, so before the column exists.
        await local.client.query(`INSERT INTO "MobileLoginHandoff"
            (attempt_id, code_hash, code_challenge, app_state, user_id, site_ids, roles, expires_at)
            VALUES ($1, repeat('0', 64), repeat('c', 43), repeat('S', 32), 'user-1', ARRAY['site-1'], ARRAY['user'],
                    now() + interval '5 minutes')`, [randomUUID()]);
        const migration = await readFile('db-migrations/20261118191802_mobile_login_handoff_session_version.sql', 'utf8');
        await local.client.query(migration);
        await local.client.query(migration);
        const allowNoSites = await readFile('db-migrations/20261215224442_mobile_login_handoff_allow_no_sites.sql', 'utf8');
        await local.client.query(allowNoSites);
        await local.client.query(allowNoSites);
        await local.client.query('CREATE TEMP TABLE "MobileConnectTicket" (id text)');
        await local.client.query('CREATE TEMP TABLE "RevokedWebSession" (id text PRIMARY KEY, expires_at timestamptz)');
        await local.client.query(await readFile('db-migrations/20261216060155_mobile_connect_session_identity.sql', 'utf8'));
        await local.client.query(`CREATE TEMP TABLE "User" (
            id text PRIMARY KEY, email text, roles text[] NOT NULL DEFAULT '{}'::text[], is_active boolean DEFAULT true,
            session_version integer NOT NULL DEFAULT 0, access_token text, refresh_token text
        )`);
        await local.client.query(`CREATE TEMP TABLE "EmailChallenge" (
            user_id text, purpose text NOT NULL, expires_at timestamptz NOT NULL, consumed_at timestamptz
        )`);
        await local.client.query('CREATE TEMP TABLE "WebAuthnChallenge" (LIKE "EmailChallenge")');
        // The columns of the OAuth tables that sign-out-everywhere revokes.
        await local.client.query('CREATE TEMP TABLE "OAuthGrant" (id uuid PRIMARY KEY, user_id text NOT NULL, revoked_at timestamptz)');
        await local.client.query('CREATE TEMP TABLE "OAuthToken" (grant_id uuid NOT NULL, kind text NOT NULL, revoked_at timestamptz)');
    });
    afterAll(async () => {
        await local.client?.query('DROP TABLE IF EXISTS "MobileLoginHandoff"');
        await local.client?.end();
    });
    beforeEach(async () => {
        vi.restoreAllMocks();
        await local.client.query('DELETE FROM "MobileLoginHandoff" WHERE session_version IS NOT NULL');
        await local.client.query('TRUNCATE "User", "OAuthGrant", "OAuthToken", "EmailChallenge", "WebAuthnChallenge"');
        await local.client.query(`INSERT INTO "User" (id, roles) VALUES ('user-1', ARRAY['user'])`);
    });

    it.each([
        ['EmailChallenge', 'email_change', 'sign_in'],
        ['WebAuthnChallenge', 'register', 'authenticate'],
    ])('expires only this user’s pending account changes in %s', async (table, change, login) => {
        await local.client.query(`INSERT INTO "${table}" (user_id, purpose, expires_at, consumed_at) VALUES
            ('user-1', $1, 'infinity', NULL),
            ('user-2', $1, 'infinity', NULL),
            ('user-1', $2, 'infinity', NULL),
            ('user-1', $1, 'infinity', now()),
            ('user-1', $1, '-infinity', NULL)`, [change, login]);

        await signOutEverywhere();

        const changed = await local.client.query(`SELECT user_id, purpose, expires_at <= now() AS expired,
            consumed_at IS NULL AS pending FROM "${table}" WHERE isfinite(expires_at)`);
        expect(changed.rows).toEqual([{ user_id: 'user-1', purpose: change, expired: true, pending: true }]);
    });

    it('disconnects every connected AI app and its tokens, leaving other users alone', async () => {
        const mine = randomUUID();
        const theirs = randomUUID();
        await local.client.query(`INSERT INTO "OAuthGrant" (id, user_id) VALUES ($1, 'user-1'), ($2, 'user-2')`, [mine, theirs]);
        await local.client.query(`INSERT INTO "OAuthToken" (grant_id, kind) VALUES ($1, 'access'), ($1, 'refresh'), ($2, 'access')`, [mine, theirs]);

        expect(await signOutEverywhere()).toEqual({ disconnectedApps: 1 });

        const grants = await local.client.query('SELECT user_id, revoked_at IS NOT NULL AS revoked FROM "OAuthGrant" ORDER BY user_id');
        expect(grants.rows).toEqual([{ user_id: 'user-1', revoked: true }, { user_id: 'user-2', revoked: false }]);
        const tokens = await local.client.query(
            'SELECT count(*)::int AS open FROM "OAuthToken" WHERE grant_id = $1 AND revoked_at IS NULL', [mine]);
        expect(tokens.rows).toEqual([{ open: 0 }]);
        const user = await local.client.query(`SELECT session_version FROM "User" WHERE id = 'user-1'`);
        expect(user.rows).toEqual([{ session_version: 1 }]);
    });

    it('refuses a fenced handoff once the account signed out everywhere, and accepts it at the current version', async () => {
        const verifier = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
        const input = {
            attemptId: randomUUID(), codeChallenge: createCodeChallenge(verifier), appState: 'S'.repeat(32),
            userId: 'user-1', siteIds: ['site-1'], roles: ['user'],
        };
        await signOutEverywhere();
        await expect(createMobileLoginHandoff({ ...input, expectedSessionVersion: 0 })).rejects.toMatchObject({ code: 'stale_session' });
        await expect(createMobileLoginHandoff({ ...input, expectedSessionVersion: 1 })).resolves.toMatchObject({ attemptId: input.attemptId });
    });

    it('refuses a handoff for an inactive account', async () => {
        await local.client.query(`UPDATE "User" SET is_active = false WHERE id = 'user-1'`);
        await expect(createMobileLoginHandoff({
            attemptId: randomUUID(), codeChallenge: createCodeChallenge('v'.repeat(43)), appState: 'S'.repeat(32),
            userId: 'user-1', siteIds: ['site-1'], roles: ['user'],
        })).rejects.toThrow();
    });

    it('opens a zero-site session only for a handoff issued for a connect', async () => {
        const startEmpty = async (allowNoSites: boolean): Promise<Attempt> => {
            const verifier = randomUUID().replaceAll('-', '') + randomUUID().replaceAll('-', '');
            const state = 'S'.repeat(32);
            const { code, attemptId } = await createMobileLoginHandoff({
                attemptId: randomUUID(), codeChallenge: createCodeChallenge(verifier), appState: state,
                userId: 'user-1', siteIds: [], roles: ['user'], allowNoSites,
            });
            return { attemptId, code, verifier, state };
        };
        local.sites = [];
        try {
            expect((await exchange(await startEmpty(false))).status).toBe(403);
            expect((await exchange(await startEmpty(true))).status).toBe(200);
        } finally {
            local.sites = [{ id: 'site-1' }];
        }
    });

    it('binds a new handoff to the session version current when it is created', async () => {
        await signOutEverywhere();
        const attempt = await startLogin();
        const { rows } = await local.client.query(
            'SELECT session_version FROM "MobileLoginHandoff" WHERE attempt_id = $1', [attempt.attemptId]);
        expect(rows).toEqual([{ session_version: 1 }]);
    });

    it('rejects a handoff created before sign out everywhere, then accepts a fresh login', async () => {
        const stale = await startLogin();
        await signOutEverywhere();

        const rejected = await exchange(stale);
        expect(rejected.status).toBe(401);
        expect(issuedCookie(rejected)).toBe('');

        const fresh = await exchange(await startLogin());
        expect(fresh.status).toBe(200);
        expect(verifySiteToken(issuedCookie(fresh))).toMatchObject({ sub: 'user-1', sites: ['site-1'], sv: 1 });
    });

    it('never mints the newer version when revocation lands after the handoff is consumed', async () => {
        const attempt = await startLogin();
        // Sign out everywhere commits between the consume and the route's user reload.
        const getById = UserRepo.prototype.getById;
        vi.spyOn(UserRepo.prototype, 'getById').mockImplementationOnce(async function (this: UserRepo, id: string) {
            await signOutEverywhere();
            return getById.call(this, id);
        });

        const response = await exchange(attempt);
        const cookie = issuedCookie(response);
        // Either no cookie at all, or one that the revocation check rejects; never sv 1.
        expect(response.status).toBe(401);
        expect(cookie).toBe('');
        // The handoff was spent: replaying it after the race still fails.
        expect((await exchange(attempt)).status).toBe(401);
    });

    it('rejects a handoff row written before the session_version column existed', async () => {
        const { rows } = await local.client.query(
            'SELECT attempt_id FROM "MobileLoginHandoff" WHERE session_version IS NULL');
        expect(rows).toHaveLength(1);
        // Even with a matching code the row is unbound, so it fails closed.
        await local.client.query(`UPDATE "MobileLoginHandoff" SET code_hash = encode(sha256($1::bytea), 'hex'),
            code_challenge = $2 WHERE session_version IS NULL`, ['C'.repeat(43), createCodeChallenge('V'.repeat(43))]);
        const response = await exchange({
            attemptId: rows[0].attempt_id, code: 'C'.repeat(43), verifier: 'V'.repeat(43), state: 'S'.repeat(32),
        });
        expect(response.status).toBe(401);
        expect(issuedCookie(response)).toBe('');
    });
});
