import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query, connect } }));
import { consumeEmailChallenge, createEmailChallenge } from './email-challenge-repo';
import { hashChallengeSecret } from './email-challenge-secrets';

// Run with npm run test:compact -- src/lib/accounts/email-challenge-repo.postgres.test.ts.
// The runner creates a private local cluster; no .env or production DB is used.
const migrations = ['20261214190822_auth_rate_limit.sql', '20261214191107_email_sign_in_challenge.sql',
    '20261214220257_account_pruning_indexes.sql']
    .map(name => readFileSync(new URL(`../../../db-migrations/${name}`, import.meta.url), 'utf8'));

const SCHEMA = 'email_challenge_test';
const email = 'Rider@Example.com';

describe.skipIf(!process.env.COMPACT_HISTORY_TEST_SOCKET)('EmailChallenge against PostgreSQL', () => {
    let pool: Pool;

    beforeAll(async () => {
        // Real connections, not temp tables: the concurrency test needs two sessions to see one row.
        pool = new Pool({ host: process.env.COMPACT_HISTORY_TEST_SOCKET, port: 55439, database: 'postgres',
            user: process.env.USER, max: 2, options: `-c search_path=${SCHEMA}` });
        await pool.query(`CREATE SCHEMA IF NOT EXISTS ${SCHEMA}`);
        for (const role of ['anon', 'authenticated', 'service_role']) {
            await pool.query(`DO $$ BEGIN CREATE ROLE ${role} NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$`);
        }
        await pool.query(`CREATE TABLE IF NOT EXISTS "User" (id text PRIMARY KEY)`);
        await pool.query(`INSERT INTO "User" (id) VALUES ('u1'), ('u2') ON CONFLICT DO NOTHING`);
        for (const migration of migrations) await pool.query(migration);
        // Idempotent: a re-run must not fail on the table, policy or grants.
        for (const migration of migrations) await pool.query(migration);
        connect.mockImplementation(() => pool.connect());
        query.mockImplementation((sql: string, values?: unknown[]) => pool.query(sql, values));
    });
    afterAll(async () => {
        await pool?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await pool?.end();
    });
    beforeEach(async () => {
        await pool.query(`TRUNCATE "EmailChallenge", "AuthRateLimit"`);
    });

    const rowOf = async (challengeId: string) =>
        (await pool.query('SELECT * FROM "EmailChallenge" WHERE id = $1', [challengeId])).rows[0];

    it('the stored row holds hashes, not the code or token', async () => {
        const { challengeId, linkToken, code, expiresAt } = await createEmailChallenge({ purpose: 'sign_in', email });
        const row = await rowOf(challengeId);

        expect(row.link_hash).toBe(hashChallengeSecret(challengeId, linkToken));
        expect(row.code_hash).toBe(hashChallengeSecret(challengeId, code));
        expect(Object.values(row).map(String)).not.toContain(code);
        expect(Object.values(row).map(String)).not.toContain(linkToken);
        expect(row.email).toBe('rider@example.com');
        expect(row.failed_attempts).toBe(0);
        expect(row.consumed_at).toBeNull();
        expect(+expiresAt - Date.now()).toBeGreaterThan(14 * 60_000);
        expect(+expiresAt - Date.now()).toBeLessThanOrEqual(15 * 60_000);
    });

    it('the right code consumes the challenge once; a second use is \'used\'', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });

        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code }))
            .toEqual({ ok: true, purpose: 'sign_in', email: 'rider@example.com', userId: null });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code }))
            .toEqual({ ok: false, reason: 'used' });
    });

    it('a new change expires prior links and codes only for that account, leaving sign-in independent', async () => {
        const first = await createEmailChallenge({ purpose: 'email_change', email, userId: 'u1' });
        const other = await createEmailChallenge({ purpose: 'email_change', email, userId: 'u2' });
        const signIn = await createEmailChallenge({ purpose: 'sign_in', email });
        const latest = await createEmailChallenge({ purpose: 'email_change', email: 'new@example.com', userId: 'u1' });

        for (const proof of [{ kind: 'link', secret: first.linkToken }, { kind: 'code', secret: first.code }] as const) {
            expect(await consumeEmailChallenge(first.challengeId, proof, 'email_change', 'u1')).toEqual({ ok: false, reason: 'expired' });
        }
        expect(await consumeEmailChallenge(other.challengeId, { kind: 'code', secret: other.code }, 'email_change', 'u2')).toMatchObject({ ok: true });
        expect(await consumeEmailChallenge(signIn.challengeId, { kind: 'code', secret: signIn.code })).toMatchObject({ ok: true });
        expect(await consumeEmailChallenge(latest.challengeId, { kind: 'code', secret: latest.code }, 'email_change', 'u1'))
            .toMatchObject({ ok: true, email: 'new@example.com' });
    });

    it('concurrent change requests leave only one usable code', async () => {
        const changes = await Promise.all(['one@example.com', 'two@example.com'].map(address =>
            createEmailChallenge({ purpose: 'email_change', email: address, userId: 'u1' })));
        const results = await Promise.all(changes.map(({ challengeId, code }) =>
            consumeEmailChallenge(challengeId, { kind: 'code', secret: code }, 'email_change', 'u1')));
        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, reason: 'expired' });
    });

    it('another account cannot use a change link or spend any code attempts', async () => {
        const { challengeId, code, linkToken } = await createEmailChallenge({ purpose: 'email_change', email, userId: 'u1' });
        const wrong = code === '000000' ? '111111' : '000000';
        for (const proof of [
            { kind: 'code', secret: wrong }, { kind: 'code', secret: code }, { kind: 'link', secret: linkToken },
        ] as const) {
            expect(await consumeEmailChallenge(challengeId, proof, 'email_change', 'u2'))
                .toEqual({ ok: false, reason: 'unknown' });
        }
        expect(await rowOf(challengeId)).toMatchObject({ consumed_at: null, failed_attempts: 0 });
        const link = { kind: 'link', secret: linkToken } as const;
        expect(await consumeEmailChallenge(challengeId, link, 'email_change', 'u1')).toMatchObject({ ok: true });
        expect(await consumeEmailChallenge(challengeId, link, 'email_change', 'u2')).toEqual({ ok: false, reason: 'unknown' });
    });

    it('a challenge of another purpose reads as unknown and is left untouched', async () => {
        const { challengeId, code, linkToken } = await createEmailChallenge({ purpose: 'email_change', email, userId: 'u1' });

        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code }, 'sign_in'))
            .toEqual({ ok: false, reason: 'unknown' });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: '000000' }, 'sign_in'))
            .toEqual({ ok: false, reason: 'unknown' });
        expect(await consumeEmailChallenge(challengeId, { kind: 'link', secret: linkToken }, 'sign_in'))
            .toEqual({ ok: false, reason: 'unknown' });
        const row = await rowOf(challengeId);
        expect(row.consumed_at).toBeNull();
        expect(row.failed_attempts).toBe(0);

        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code }, 'email_change', 'u1'))
            .toEqual({ ok: true, purpose: 'email_change', email: 'rider@example.com', userId: 'u1' });
    });

    it('the link consumes the same challenge; the code then reports \'used\'', async () => {
        const { challengeId, linkToken, code } = await createEmailChallenge({ purpose: 'sign_in', email });

        expect(await consumeEmailChallenge(challengeId, { kind: 'link', secret: linkToken })).toMatchObject({ ok: true });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toEqual({ ok: false, reason: 'used' });
    });

    it('a challenge older than 15 minutes is \'expired\'', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });
        await pool.query(`UPDATE "EmailChallenge" SET created_at = now() - interval '16 minutes',
            expires_at = now() - interval '1 second' WHERE id = $1`, [challengeId]);

        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toEqual({ ok: false, reason: 'expired' });
    });

    it('the fifth wrong code makes even the right code \'too_many_attempts\'', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });
        const wrong = code === '000000' ? '111111' : '000000';

        for (let i = 0; i < 4; i++) {
            expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: wrong })).toEqual({ ok: false, reason: 'bad_secret' });
        }
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: wrong })).toEqual({ ok: false, reason: 'too_many_attempts' });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toEqual({ ok: false, reason: 'too_many_attempts' });
        expect((await rowOf(challengeId)).consumed_at).toBeNull();
    });

    it('two concurrent consumes of one challenge: exactly one succeeds', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });

        const results = await Promise.all([
            consumeEmailChallenge(challengeId, { kind: 'code', secret: code }),
            consumeEmailChallenge(challengeId, { kind: 'code', secret: code }),
        ]);

        expect(results.filter(result => result.ok)).toHaveLength(1);
        expect(results).toContainEqual({ ok: false, reason: 'used' });
        expect(pool.totalCount).toBe(2);
    });

    it('twenty parallel wrong codes get exactly five guesses; the right code is then \'too_many_attempts\'', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });
        const wrong = code === '000000' ? '111111' : '000000';

        const results = await Promise.all(Array.from({ length: 20 }, () =>
            consumeEmailChallenge(challengeId, { kind: 'code', secret: wrong })));

        expect(results.filter(result => !result.ok && result.reason === 'bad_secret')).toHaveLength(4);
        expect(results.filter(result => !result.ok && result.reason === 'too_many_attempts')).toHaveLength(16);
        expect((await rowOf(challengeId)).failed_attempts).toBe(5);
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toEqual({ ok: false, reason: 'too_many_attempts' });
    });

    it('a malformed code or an oversized secret does not count as a guess', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });

        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: '12345' })).toEqual({ ok: false, reason: 'bad_secret' });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: 'x'.repeat(65) })).toEqual({ ok: false, reason: 'bad_secret' });
        expect((await rowOf(challengeId)).failed_attempts).toBe(0);
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toMatchObject({ ok: true });
    });

    it('an unknown or malformed challenge id is \'unknown\'', async () => {
        expect(await consumeEmailChallenge('00000000-0000-4000-8000-000000000000', { kind: 'code', secret: '123456' }))
            .toEqual({ ok: false, reason: 'unknown' });
        expect(await consumeEmailChallenge('not-a-uuid', { kind: 'code', secret: '123456' }))
            .toEqual({ ok: false, reason: 'unknown' });
    });

    it('a wrong link is \'bad_secret\' and does not use up the code attempts', async () => {
        const { challengeId, code } = await createEmailChallenge({ purpose: 'sign_in', email });

        expect(await consumeEmailChallenge(challengeId, { kind: 'link', secret: 'not-the-token' })).toEqual({ ok: false, reason: 'bad_secret' });
        expect(await consumeEmailChallenge(challengeId, { kind: 'code', secret: code })).toMatchObject({ ok: true });
    });

    it('creating a challenge deletes challenges and rate-limit rows older than a day', async () => {
        await pool.query(`INSERT INTO "EmailChallenge" (id, purpose, email, link_hash, code_hash, expires_at)
            VALUES ('11111111-1111-4111-8111-111111111111', 'sign_in', 'old@example.com', 'h', 'h', now() - interval '2 days'),
                   ('22222222-2222-4222-8222-222222222222', 'sign_in', 'recent@example.com', 'h', 'h', now() - interval '1 hour')`);
        await pool.query(`INSERT INTO "AuthRateLimit" (bucket, window_start, count) VALUES
            ('send_per_ip:old', now() - interval '2 days', 1), ('send_per_ip:recent', now() - interval '1 hour', 1)`);

        await createEmailChallenge({ purpose: 'sign_in', email });

        const challenges = (await pool.query('SELECT id FROM "EmailChallenge" ORDER BY id')).rows.map(row => row.id);
        expect(challenges).not.toContain('11111111-1111-4111-8111-111111111111');
        expect(challenges).toContain('22222222-2222-4222-8222-222222222222');
        const buckets = (await pool.query('SELECT bucket FROM "AuthRateLimit" ORDER BY bucket')).rows.map(row => row.bucket);
        expect(buckets).toEqual(['send_per_ip:recent']);
    });
});
