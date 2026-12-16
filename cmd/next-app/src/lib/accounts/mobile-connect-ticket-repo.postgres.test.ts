import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query, connect } }));
import { claimMobileConnectTicket, createMobileConnectTicket, peekMobileConnectTicket } from './mobile-connect-ticket-repo';
import { hashCarryoverSecret } from './session-carryover-repo';

const identity = { sessionId: 'test-session', originalIat: Math.floor(Date.now() / 1000) };

// Run with npm run test:compact -- src/lib/accounts/mobile-connect-ticket-repo.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migration = readFileSync(
    new URL('../../../db-migrations/20261215184628_mobile_connect_ticket.sql', import.meta.url), 'utf8');

const SCHEMA = 'mobile_connect_ticket_test';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('MobileConnectTicket against PostgreSQL', () => {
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
        await pool.query('CREATE TABLE "MobileLoginHandoff" (id text)');
        await pool.query('CREATE TABLE "RevokedWebSession" (id text PRIMARY KEY, expires_at timestamptz)');
        const identityMigration = readFileSync(new URL('../../../db-migrations/20261216060155_mobile_connect_session_identity.sql', import.meta.url), 'utf8');
        await pool.query(identityMigration);
        await pool.query(identityMigration);
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query(`TRUNCATE "MobileConnectTicket", "RevokedWebSession"`);
    });

    const rowOf = async (ticket: string) =>
        (await pool.query('SELECT * FROM "MobileConnectTicket" WHERE ticket_hash = $1', [hashCarryoverSecret(ticket)])).rows[0];

    it('rejects a logged-out session on both peek and claim', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 3 });
        const { revokeSession } = await import('../session-revocation-repo');
        await revokeSession(identity.sessionId, identity.originalIat);
        expect(await peekMobileConnectTicket(ticket)).toEqual({ ok: false, reason: 'stale_session' });
        expect(await claimMobileConnectTicket(ticket)).toEqual({ ok: false, reason: 'stale_session' });
    });

    it('claims a ticket once', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 3 });

        expect(await claimMobileConnectTicket(ticket)).toEqual({ ok: true, ...identity, userId: 'u1', sessionVersion: 3 });
        expect(await claimMobileConnectTicket(ticket)).toEqual({ ok: false, reason: 'used' });
        expect((await rowOf(ticket)).consumed_at).not.toBeNull();
    });

    it('expires 10 minutes after creation', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        const row = await rowOf(ticket);
        const lifetimeMs = new Date(row.expires_at).getTime() - new Date(row.created_at).getTime();
        expect(lifetimeMs).toBe(600_000);
    });

    it('refuses an expired ticket', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        await pool.query(`UPDATE "MobileConnectTicket" SET expires_at = now() - interval '1 second' WHERE ticket_hash = $1`,
            [hashCarryoverSecret(ticket)]);

        expect(await claimMobileConnectTicket(ticket)).toEqual({ ok: false, reason: 'expired' });
        expect((await rowOf(ticket)).consumed_at).toBeNull();
    });

    it('refuses an unknown ticket', async () => {
        expect(await claimMobileConnectTicket('never-issued')).toEqual({ ok: false, reason: 'unknown' });
    });

    it('allows exactly one of two concurrent claims', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });

        const results = await Promise.all([claimMobileConnectTicket(ticket), claimMobileConnectTicket(ticket)]);

        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, reason: 'used' });
    });

    it('peeks a live ticket without consuming it', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 3 });

        expect(await peekMobileConnectTicket(ticket)).toEqual({ ok: true, ...identity, userId: 'u1', sessionVersion: 3 });
        expect(await peekMobileConnectTicket(ticket)).toEqual({ ok: true, ...identity, userId: 'u1', sessionVersion: 3 });
        expect((await rowOf(ticket)).consumed_at).toBeNull();
        expect(await claimMobileConnectTicket(ticket)).toEqual({ ok: true, ...identity, userId: 'u1', sessionVersion: 3 });
    });

    it('peek reports used, expired and unknown tickets', async () => {
        const used = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        await claimMobileConnectTicket(used);
        const expired = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        await pool.query(`UPDATE "MobileConnectTicket" SET expires_at = now() - interval '1 second' WHERE ticket_hash = $1`,
            [hashCarryoverSecret(expired)]);

        expect(await peekMobileConnectTicket(used)).toEqual({ ok: false, reason: 'used' });
        expect(await peekMobileConnectTicket(expired)).toEqual({ ok: false, reason: 'expired' });
        expect(await peekMobileConnectTicket('never-issued')).toEqual({ ok: false, reason: 'unknown' });
        expect((await rowOf(expired)).consumed_at).toBeNull();
    });

    it('deletes tickets with the account', async () => {
        const ticket = await createMobileConnectTicket({ ...identity, userId: 'u2', sessionVersion: 1 });
        await pool.query(`DELETE FROM "User" WHERE id = 'u2'`);

        expect(await rowOf(ticket)).toBeUndefined();
        await pool.query(`INSERT INTO "User" (id) VALUES ('u2') ON CONFLICT DO NOTHING`);
    });

    it('prunes rows expired over a day ago on insert, keeps recent ones', async () => {
        await pool.query(`INSERT INTO "MobileConnectTicket" (ticket_hash, user_id, session_version, expires_at)
            VALUES ('old-hash', 'u1', 1, now() - interval '2 days'),
                   ('recent-hash', 'u1', 1, now() - interval '1 hour')`);

        await createMobileConnectTicket({ ...identity, userId: 'u2', sessionVersion: 1 });

        const hashes = (await pool.query('SELECT ticket_hash FROM "MobileConnectTicket" ORDER BY ticket_hash'))
            .rows.map(row => row.ticket_hash);
        expect(hashes).not.toContain('old-hash');
        expect(hashes).toContain('recent-hash');
    });

    it('supersedes the account earlier unconsumed tickets, keeping consumed rows and other accounts', async () => {
        const first = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        const used = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });
        await claimMobileConnectTicket(used);
        const other = await createMobileConnectTicket({ ...identity, userId: 'u2', sessionVersion: 1 });
        const latest = await createMobileConnectTicket({ ...identity, userId: 'u1', sessionVersion: 1 });

        expect(await rowOf(first)).toBeUndefined();
        expect(await rowOf(used)).toBeDefined();
        expect(await rowOf(other)).toBeDefined();
        expect(await rowOf(latest)).toBeDefined();
    });
});
