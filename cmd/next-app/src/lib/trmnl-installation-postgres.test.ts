import { readFile } from 'node:fs/promises';
import { backfillTrmnlTokens } from './trmnl-token-backfill';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createActivityTestDatabase, safeActivityTestSocket } from './battery-hold-activity-test-db';
import { TrmnlInstallationRepo } from './trmnl-installation-repo';
import { GET as manage } from '@/app/api/trmnl/manage/route';
import { POST as webhook } from '@/app/api/trmnl/webhook/route';
import { loadManageInitialData } from './trmnl-manage-client';

vi.mock('./emergency-controls', () => ({ isPaused: async () => false }));
vi.mock('./auth-checks', () => ({
    getCurrentUser: async () => ({ id: 'installer' }),
    getAuthorizedSiteIds: async () => ['home'],
}));

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('./db', async importOriginal => ({
    ...await importOriginal<typeof import('./db')>(),
    pool: { query, connect },
}));

describe.skipIf(!safeActivityTestSocket)('loose TRMNL claims (PostgreSQL)', () => {
    let pool: Pool;
    const repo = new TrmnlInstallationRepo();
    const maxAgeMs = 15 * 60 * 1000;

    beforeAll(async () => {
        vi.stubEnv('TOKEN_FINGERPRINT_KEY', Buffer.alloc(32, 2).toString('base64'));
        vi.stubEnv('TOKEN_ENCRYPTION_KEYS', 'test:' + Buffer.alloc(32, 1).toString('base64'));
        pool = await createActivityTestDatabase('trmnl_installation_claims');
        query.mockImplementation(pool.query.bind(pool));
        connect.mockImplementation(pool.connect.bind(pool));
        await pool.query(`
            CREATE TABLE "TrmnlInstallation" (
                id serial PRIMARY KEY,
                uuid text UNIQUE,
                site_id text NOT NULL,
                plugin_setting_id integer,
                access_token text,
                refresh_token text,
                installed_by_user_id text,
                created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
                json jsonb
            )
        `);
        const sql = await readFile('db-migrations/20261212122933_trmnl_token_fingerprint.sql', 'utf8');
        await pool.query(sql);
        await pool.query(sql);
    });

    afterAll(async () => { vi.unstubAllEnvs(); await pool?.end(); });

    beforeEach(async () => {
        await pool.query('TRUNCATE "TrmnlInstallation"');
    });

    const confirm = () => webhook(new Request('https://example.test/api/trmnl/webhook', {
        method: 'POST', headers: { Authorization: 'Bearer shared' },
        body: JSON.stringify({ user: { uuid: 'display', plugin_setting_id: 42 } }),
    }));

    it('coalesces simultaneous setup retries and refreshes the window for the one-shot webhook', async () => {
        const setup = () => repo.create('home', null, null, {}, 'shared', 'installer');
        const ids = await Promise.all([setup(), setup(), setup()]);
        expect(new Set(ids).size).toBe(1);
        await pool.query(`UPDATE "TrmnlInstallation" SET created_at = now() - interval '12 minutes'`);
        expect(await setup()).toBe(ids[0]);
        expect(await repo.findRecentLoosePending(60_000)).toHaveLength(1);
        expect((await confirm()).status).toBe(200);
        expect((await repo.findByUuid('display'))?.id).toBe(ids[0]);
        expect(await setup()).not.toBe(ids[0]);
        expect((await repo.findByUuid('display'))?.plugin_setting_id).toBe(42);
    });

    it('does not revive expired setups or choose among legacy duplicates', async () => {
        const setup = () => repo.create('home', null, null, {}, 'shared', 'installer');
        const expired = await setup();
        await pool.query(`UPDATE "TrmnlInstallation" SET created_at = now() - interval '16 minutes'`);
        expect(await setup()).not.toBe(expired);
        await pool.query(`
            UPDATE "TrmnlInstallation" SET created_at = now() - interval '2 minutes'
        `);
        await expect(setup()).rejects.toThrow('Ambiguous pending TRMNL setup');
        expect(await repo.findRecentLoosePending(60_000)).toHaveLength(0);
        expect((await confirm()).status).toBe(409);
    });

    it.each([['other', 'installer'], ['home', 'other']])('keeps conflicting claims separate for %s / %s', async (home, user) => {
        const id = await repo.create('home', null, null, {}, 'shared', 'installer');
        expect(await repo.create(home, null, null, {}, 'shared', user)).not.toBe(id);
        expect((await confirm()).status).toBe(409);
        expect(await repo.findByUuid('display')).toBeUndefined();
    });

    it('recovers Configure when TRMNL confirms the matching pending installation after the first read', async () => {
        const id = await repo.create('home', null, null, {}, 'matching', 'installer');
        const other = await repo.create('home', null, null, {}, 'unrelated', 'installer');
        const statuses: number[] = [];
        const result = await loadManageInitialData({
            uuid: 'display', onRedirect: vi.fn(),
            fetchImpl: async url => {
                if (url === '/api/sites') return Response.json([{ id: 'home' }]);
                const response = await manage(new Request(new URL(String(url), 'https://example.test')));
                statuses.push(response.status);
                if (statuses.length === 1) {
                    const confirmation = await webhook(new Request('https://example.test/api/trmnl/webhook', {
                        method: 'POST', headers: { Authorization: 'Bearer matching' },
                        body: JSON.stringify({ user: { uuid: 'display', plugin_setting_id: 42 } }),
                    }));
                    expect(confirmation.status).toBe(200);
                }
                return response;
            },
        });
        expect(statuses).toEqual([403, 200]);
        expect(result.installData).toMatchObject({ site_id: 'home', plugin_setting_id: 42 });
        expect((await repo.findByUuid('display'))?.id).toBe(id);
        expect((await repo.findById(other!))?.uuid).toBeNull();
    });

    it('backfills legacy tokens and binds encrypted installations without storing raw credentials', async () => {
        await pool.query(`INSERT INTO "TrmnlInstallation" (site_id, access_token, refresh_token)
                          VALUES ('home-a', 'legacy', 'old-refresh')`);
        const id = await repo.create('home-b', null, null, {}, 'fresh');
        expect(await backfillTrmnlTokens(pool, { dryRun: true })).toEqual({ scanned: 1, updated: 0, raced: 0 });
        expect(await backfillTrmnlTokens(pool)).toEqual({ scanned: 1, updated: 1, raced: 0 });
        expect(await backfillTrmnlTokens(pool)).toEqual({ scanned: 0, updated: 0, raced: 0 });
        const stored = await pool.query('SELECT * FROM "TrmnlInstallation" ORDER BY site_id');
        for (const row of stored.rows) {
            expect(row.access_token).toMatch(/^enc:v1:test:/);
            expect(row.access_token_fp).toBeTruthy();
        }
        expect(stored.rows[0].refresh_token).toMatch(/^enc:v1:test:/);
        expect(await repo.findBySiteId('home-a')).toMatchObject({ access_token: 'legacy', refresh_token: 'old-refresh' });
        expect(await repo.claimPendingById(id!, 'device-b', 102, {}, { accessToken: 'fresh', maxAgeMs })).toBe(true);
    });

    it('keeps concurrent installations bound to their own credentials', async () => {
        await pool.query(`
            INSERT INTO "TrmnlInstallation" (id, site_id, access_token)
            VALUES (1, 'home-a', 'first'), (2, 'home-b', 'second')
        `);
        const claim = (id: number, uuid: string, accessToken: string) =>
            repo.claimPendingById(id, uuid, id + 100, {}, { accessToken, maxAgeMs });

        expect(await claim(1, 'device-b', 'second')).toBe(false);
        expect(await Promise.all([claim(1, 'device-a', 'first'), claim(2, 'device-b', 'second')]))
            .toEqual([true, true]);
        expect((await pool.query('SELECT uuid, site_id FROM "TrmnlInstallation" ORDER BY id')).rows)
            .toEqual([{ uuid: 'device-a', site_id: 'home-a' }, { uuid: 'device-b', site_id: 'home-b' }]);
    });

    it('refuses a duplicate appearing after lookup and refuses an expired claim', async () => {
        await pool.query(`
            INSERT INTO "TrmnlInstallation" (id, site_id, access_token, created_at)
            VALUES (1, 'home-a', 'shared', NOW()), (2, 'home-b', 'shared', NOW()),
                   (3, 'home-a', 'expired', NOW() - interval '16 minutes')
        `);
        expect(await repo.claimPendingById(1, 'device-a', 101, {}, { accessToken: 'shared', maxAgeMs })).toBe(false);
        expect(await repo.claimPendingById(3, 'device-a', 101, {}, { accessToken: 'expired', maxAgeMs })).toBe(false);
        expect((await pool.query('SELECT id FROM "TrmnlInstallation" WHERE uuid IS NOT NULL')).rows).toEqual([]);
    });
});
