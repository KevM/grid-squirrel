import { readFile } from 'node:fs/promises';
import { backfillTrmnlTokens } from './trmnl-token-backfill';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { createActivityTestDatabase, safeActivityTestSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { TrmnlInstallationRepo, TrmnlPluginConflictError } from './trmnl-installation-repo';
import { GET as manage, POST as saveSettings } from '@/app/api/trmnl/manage/route';
import { POST as uninstall } from '@/app/api/trmnl/uninstall/route';
import { POST as webhook } from '@/app/api/trmnl/webhook/route';
import { loadManageInitialData } from '../components/trmnl-manage-client';

vi.mock('@/lib/emergency-controls', () => ({ isPaused: async () => false }));
vi.mock('@/lib/auth-checks', () => ({
    getCurrentUser: async () => ({ id: 'installer' }),
    getAuthorizedSiteIds: async () => ['home'],
}));

const { query, connect } = vi.hoisted(() => ({ query: vi.fn(), connect: vi.fn() }));
vi.mock('@/lib/db', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/db')>(),
    pool: { query, connect },
}));

describe.skipIf(!safeActivityTestSocket)('TRMNL claims (PostgreSQL)', () => {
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
                plugin_setting_id_verified boolean NOT NULL DEFAULT false,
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

    const verified = (home = 'home', installer = 'installer', token = 'shared') =>
        repo.create(home, null, 42, {}, token, installer, { pluginSettingIdVerified: true });

    it('distinguishes empty and omitted site permissions while always enforcing installer identity', async () => {
        const link = (home: string, installer: string, allowedExistingSiteIds?: string[]) =>
            repo.create(home, 'display', null, {}, 'token', installer, { allowedExistingSiteIds });
        const id = await link('home', 'installer', []);
        expect(id).toBeTypeOf('number');
        expect(await link('other', 'installer', [])).toBeNull();
        expect(await link('other', 'installer', ['other'])).toBeNull();
        expect(await link('other', 'stranger')).toBeNull();
        expect((await repo.findByUuid('display'))?.site_id).toBe('home');
        expect(await link('other', 'installer', ['home'])).toBe(id);
        expect(await link('home', 'installer')).toBe(id);
    });

    it('distinguishes a reserved plugin from a rejected ownership check', async () => {
        const link = (installer: string, pluginId: number) =>
            repo.create('home', 'display', pluginId, {}, 'token', installer, { allowedExistingSiteIds: ['home'] });
        await verified();
        await expect(link('installer', 42)).rejects.toBeInstanceOf(TrmnlPluginConflictError);
        expect(await link('installer', 43)).toBeTypeOf('number');
        expect(await link('someone-else', 43)).toBeNull();
        expect((await repo.findByUuid('display'))?.installed_by_user_id).toBe('installer');
    });

    it.each(['setup', 'metadata'])('serializes linked %s with a competing reservation', async source => {
        const link = (pluginId: number | null) => repo.create('other', 'display', pluginId, {}, 'other-token', 'other', {
            allowedExistingSiteIds: ['other'],
        });
        const id = source === 'metadata' ? await link(null) : null;
        const [pending, linked] = await Promise.all([
            verified(),
            source === 'setup' ? link(42).catch(error => {
                if (error instanceof TrmnlPluginConflictError) return null;
                throw error;
            }) : repo.updateWebhookMetadata(id!, 'display', 'other', 42, {}),
        ]);
        expect([pending, linked].filter(Boolean)).toHaveLength(1);
        expect((await pool.query('SELECT id FROM "TrmnlInstallation" WHERE plugin_setting_id = 42')).rows).toHaveLength(1);
    });

    it('rechecks loose expiry after waiting for the plugin lock', async () => {
        const id = await repo.create('home', null, null, {}, 'shared', 'installer');
        const blocker = await pool.connect();
        await blocker.query('BEGIN');
        let claim;
        try {
            await blocker.query("SELECT pg_advisory_xact_lock(hashtextextended('trmnl:plugin:42', 0))");
            claim = repo.claimPendingById(id!, 'display', 42, {}, { accessToken: 'shared', maxAgeMs });
            // Put expiry between transaction start and lock release without relying on timer precision.
            await vi.waitFor(async () => {
                const result = await pool.query(`
                    UPDATE "TrmnlInstallation" SET created_at = a.xact_start - interval '15 minutes' + interval '1 ms'
                    FROM pg_stat_activity a WHERE a.datname = current_database() AND a.wait_event = 'advisory'
                      AND a.xact_start < clock_timestamp() - interval '1 ms' AND id = $1
                `, [id]);
                expect(result.rowCount).toBe(1);
            });
        } finally {
            await blocker.query('ROLLBACK');
            blocker.release();
        }
        expect(await claim).toBe(false);
    });

    it('requires the exact stored credential for uninstall and handles retries privately', async () => {
        await verified();
        expect((await confirm()).status).toBe(200);
        const send = async (token: string) => {
            const response = await uninstall(new Request('https://example.test/api/trmnl/uninstall', {
                method: 'POST', headers: { Authorization: `Bearer ${token}` },
                body: JSON.stringify({ user_uuid: 'display' }),
            }));
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ success: true });
        };
        await send('wrong');
        expect(await repo.findByUuid('display')).toBeDefined();
        await send('shared');
        expect(await repo.findByUuid('display')).toBeUndefined();
        await send('shared');
    });

    it('links the largest PostgreSQL integer plugin ID', async () => {
        const pluginId = 2_147_483_647;
        await repo.create('home', null, pluginId, {}, 'shared', 'installer', { pluginSettingIdVerified: true });
        const response = await webhook(new Request('https://example.test/api/trmnl/webhook', {
            method: 'POST', headers: { Authorization: 'Bearer shared' },
            body: JSON.stringify({ user: { uuid: 'display', plugin_setting_id: String(pluginId) } }),
        }));
        expect(response.status).toBe(200);
        expect((await repo.findByUuid('display'))?.plugin_setting_id).toBe(pluginId);
    });

    it.each([2147483648, '2147483648'])('rejects oversized plugin ID %s before looking up either UUID', async pluginId => {
        await repo.create('home', 'display', 42, {}, 'stored', 'installer', { allowedExistingSiteIds: ['home'] });
        const before = await pool.query('SELECT * FROM "TrmnlInstallation"');
        query.mockClear();
        const send = (uuid: string) => webhook(new Request('https://example.test/api/trmnl/webhook', {
            method: 'POST', headers: { Authorization: 'Bearer unmatched' },
            body: JSON.stringify({ user: { uuid, plugin_setting_id: pluginId } }),
        }));
        const linked = await send('display');
        const missing = await send('missing');
        expect(missing.status).toBe(linked.status);
        expect(await missing.json()).toEqual(await linked.json());
        expect(linked.status).toBe(400);
        expect(query).not.toHaveBeenCalled();
        expect((await pool.query('SELECT * FROM "TrmnlInstallation"')).rows).toEqual(before.rows);
    });

    it.each(['display', null])('gives the same webhook denial for missing and unreadable installations (uuid %s)', async uuid => {
        const missing = await confirm();
        await pool.query(`INSERT INTO "TrmnlInstallation" (uuid, site_id, access_token)
            VALUES ($1, 'home', 'enc:v1:missing:invalid:invalid')`, [uuid]);
        const unreadable = await confirm();
        expect(missing.status).toBe(401);
        expect(unreadable.status).toBe(missing.status);
        expect(await unreadable.json()).toEqual(await missing.json());
    });

    it('serializes verified setup retries and leaves claimed displays alone', async () => {
        const ids = await Promise.all([verified(), verified(), verified()]);
        expect(new Set(ids).size).toBe(1);
        expect(ids[0]).not.toBeNull();
        expect((await confirm()).status).toBe(200);
        expect((await repo.findByUuid('display'))?.id).toBe(ids[0]);
        expect(await verified()).toBeNull();
        expect((await pool.query('SELECT id FROM "TrmnlInstallation"')).rows).toEqual([{ id: ids[0] }]);
    });

    it.each([
        ['other', 'installer', 'shared'],
        ['home', 'other', 'shared'],
        ['home', 'installer', 'different'],
    ])('rejects competing verified setup for %s / %s / %s', async (home, installer, token) => {
        const ids = await Promise.all([verified(), verified(home, installer, token)]);
        expect(ids.filter(id => id !== null)).toHaveLength(1);
        expect((await pool.query('SELECT id FROM "TrmnlInstallation"')).rows).toHaveLength(1);
    });

    it('rechecks verification and the exact plugin ID before binding a UUID', async () => {
        const id = await verified();
        expect(await repo.claimPendingById(id!, 'display', 43, {})).toBe(false);
        await pool.query('UPDATE "TrmnlInstallation" SET plugin_setting_id_verified = false');
        expect(await repo.claimPendingById(id!, 'display', 42, {})).toBe(false);
        expect(await repo.findByUuid('display')).toBeUndefined();
    });

    it('returns a conflict when two authenticated plugins claim the same display', async () => {
        const ids = [42, 43];
        for (const id of ids) {
            await repo.create('home', null, id, {}, 'token-' + id, 'installer', { pluginSettingIdVerified: true });
        }
        // Make both webhooks finish authentication before either can write.
        const claim = TrmnlInstallationRepo.prototype.claimPendingById;
        const ready = Promise.withResolvers<void>();
        let arrivals = 0;
        const barrier = vi.spyOn(TrmnlInstallationRepo.prototype, 'claimPendingById')
            .mockImplementation(async function (this: TrmnlInstallationRepo, ...args) {
                if (++arrivals === 2) ready.resolve();
                await ready.promise;
                return claim.apply(this, args);
            });
        try {
            const responses = await Promise.all(ids.map(id => webhook(new Request('https://example.test/api/trmnl/webhook', {
                method: 'POST', headers: { Authorization: 'Bearer token-' + id },
                body: JSON.stringify({ user: { uuid: 'display', plugin_setting_id: id } }),
            }))));
            expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
            const winner = ids[responses.findIndex(response => response.ok)];
            const { rows } = await pool.query('SELECT plugin_setting_id, uuid FROM "TrmnlInstallation" ORDER BY plugin_setting_id');
            expect(rows).toEqual(ids.map(id => ({ plugin_setting_id: id, uuid: id === winner ? 'display' : null })));
        } finally {
            barrier.mockRestore();
        }
    });

    it('allows only one competing UUID to claim a verified setup', async () => {
        const id = await verified();
        const results = await Promise.all(['first', 'second'].map(uuid => repo.claimPendingById(id!, uuid, 42, {})));
        expect(results.sort()).toEqual([false, true]);
    });

    it('serializes a loose claim racing a verified reservation for the same plugin', async () => {
        const loose = await repo.create('other', null, null, {}, 'other-token', 'other');
        const [reservation, claim] = await Promise.all([
            verified(),
            repo.claimPendingById(loose!, 'display', 42, {}, { accessToken: 'other-token', maxAgeMs }),
        ]);
        expect(claim).toBe(reservation === null);
        expect((await pool.query('SELECT id FROM "TrmnlInstallation" WHERE plugin_setting_id = 42')).rows)
            .toEqual([{ id: reservation ?? loose }]);
    });

    it('does not reveal duplicate pending records to an unmatched webhook', async () => {
        await verified('home', 'installer', 'different');
        await pool.query(`INSERT INTO "TrmnlInstallation" (site_id, plugin_setting_id, plugin_setting_id_verified)
                          VALUES ('other', 42, true)`);
        const response = await confirm();
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Unauthorized: Invalid opaque token' });
        expect(await repo.findByUuid('display')).toBeUndefined();
    });

    it('rejects duplicate plugin IDs at lookup and again at claim without falling back to loose setup', async () => {
        const id = await verified();
        await repo.create('home', null, null, {}, 'shared', 'installer');
        await pool.query(`INSERT INTO "TrmnlInstallation" (site_id, plugin_setting_id, plugin_setting_id_verified)
                          VALUES ('other', 42, true)`);
        expect((await confirm()).status).toBe(409);
        expect(await verified()).toBeNull();
        expect(await repo.claimPendingById(id!, 'display', 42, {})).toBe(false);
        expect(await repo.findByUuid('display')).toBeUndefined();
    });

    it('never falls through to a loose match on a plugin credential mismatch', async () => {
        await verified('other', 'other', 'different');
        await repo.create('home', null, null, {}, 'shared', 'installer');
        expect((await confirm()).status).toBe(401);
        expect(await repo.findByUuid('display')).toBeUndefined();
    });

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

    it.each(['GET', 'POST'])('keeps %s settings independent of unreadable credentials', async method => {
        await pool.query(`INSERT INTO "TrmnlInstallation" (uuid, site_id, installed_by_user_id, access_token)
            VALUES ('display', 'home', 'other', 'enc:v1:missing:invalid:invalid')`);
        await expect(repo.findByUuid('display', { includeTokens: true })).rejects.toThrow();
        const metadata = await repo.findByUuid('display');
        expect(metadata).toMatchObject({ uuid: 'display', site_id: 'home' });
        expect(metadata).not.toHaveProperty('access_token');
        expect(metadata).not.toHaveProperty('refresh_token');
        expect(await repo.findBySiteId('home')).toEqual(metadata);
        expect(await repo.findAllBySiteId('home')).toEqual([metadata]);

        const request = (uuid: string) => method === 'GET'
            ? manage(new Request(`https://example.test/api/trmnl/manage?uuid=${uuid}`))
            : saveSettings(new Request('https://example.test/api/trmnl/manage', {
                method: 'POST', body: JSON.stringify({ uuid, site_id: 'home', component_screens: ['solar_overview'] }),
            }));
        const missing = await request('missing');
        const denied = await request('display');
        expect(missing.status).toBe(403);
        expect(denied.status).toBe(missing.status);
        expect(await denied.json()).toEqual(await missing.json());
        await pool.query(`UPDATE "TrmnlInstallation" SET installed_by_user_id = 'installer' WHERE uuid = 'display'`);
        expect((await request('display')).status).toBe(200);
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
        expect(await repo.findBySiteId('home-a', { includeTokens: true })).toMatchObject({ access_token: 'legacy', refresh_token: 'old-refresh' });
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
