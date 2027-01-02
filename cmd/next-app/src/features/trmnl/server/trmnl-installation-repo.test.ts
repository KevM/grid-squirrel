import { beforeEach, describe, expect, it, vi } from 'vitest';

const { queryMock, connect } = vi.hoisted(() => ({
    connect: vi.fn(),
    queryMock: vi.fn()
}));

vi.mock('@/lib/db', () => ({
    pool: {
        connect,
        query: queryMock
    }
}));

import * as installationStore from './trmnl-installation-repo';

describe('TRMNL installation operations', () => {
    beforeEach(() => {
        queryMock.mockReset();
        connect.mockReset();
        connect.mockResolvedValue({
            query: async (sql: string, params: unknown[]) =>
                sql.includes('RETURNING id') ? queryMock(sql, params) : { rows: [] },
            release: vi.fn(),
        });
        process.env.TOKEN_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 1).toString('base64')}`;
        process.env.TOKEN_FINGERPRINT_KEY = Buffer.alloc(32, 2).toString('base64');
    });

    it('findByUuid queries correct table', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 1, uuid: 'uuid-123' }] });
        const repo = installationStore;
        const result = await repo.findByUuid('uuid-123');
        expect(result?.uuid).toBe('uuid-123');
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('FROM "TrmnlInstallation" WHERE uuid = $1'),
            ['uuid-123']
        );
    });

    it('findBySiteId queries with ordering and limit', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 2 }] });
        const repo = installationStore;
        await repo.findBySiteId('site-abc');
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringMatching(/FROM "TrmnlInstallation"\s+WHERE site_id = \$1/),
            ['site-abc']
        );
    });

    it('findAllBySiteId returns every install for the site, best first, without a limit', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 2 }, { id: 1 }] });
        const repo = installationStore;
        const result = await repo.findAllBySiteId('site-abc');
        expect(result).toEqual([{ id: 2 }, { id: 1 }]);
        const [sql, params] = queryMock.mock.calls[0];
        expect(sql).toMatch(/WHERE site_id = \$1/);
        expect(sql).toMatch(/ORDER BY \(plugin_setting_id IS NOT NULL\) DESC, created_at DESC, id DESC/);
        expect(sql).not.toMatch(/LIMIT/);
        expect(params).toEqual(['site-abc']);
    });

    it('selects credentials only on explicit requests and never selects fingerprints', async () => {
        queryMock.mockResolvedValue({ rows: [] });
        const repo = installationStore;
        await repo.findByUuid('display');
        await repo.findBySiteId('site');
        await repo.findAllBySiteId('site');
        for (const [sql] of queryMock.mock.calls) {
            expect(sql).not.toMatch(/\*|access_token|refresh_token/);
        }
        expect(queryMock.mock.calls[1][0]).toContain('LIMIT 1');
        await repo.findByUuid('display', { includeTokens: true });
        expect(queryMock.mock.calls[3][0]).toContain('access_token, refresh_token');
        expect(queryMock.mock.calls[3][0]).not.toContain('access_token_fp');
    });

    it('requires a single verified pending row even when the other match is unverified', async () => {
        const repo = installationStore;
        const verified = { id: 1, plugin_setting_id_verified: true };
        const legacy = { id: 2, plugin_setting_id_verified: false };
        queryMock.mockResolvedValueOnce({ rows: [legacy] })
            .mockResolvedValueOnce({ rows: [verified, legacy] })
            .mockResolvedValueOnce({ rows: [verified] });
        expect(await repo.findPendingByPluginId(999)).toBeUndefined();
        expect(await repo.findPendingByPluginId(999)).toBe('ambiguous');
        expect(await repo.findPendingByPluginId(999)).toEqual(verified);
    });

    it('limits loose candidates to the supplied age and orders ties deterministically', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        await installationStore.findRecentLoosePending(60000);
        const [sql, args] = queryMock.mock.calls[0];
        expect(sql).toContain('uuid IS NULL');
        expect(sql).toContain('plugin_setting_id IS NULL');
        expect(sql).toContain('created_at >= NOW()');
        expect(sql).toContain('ORDER BY created_at DESC, id DESC');
        expect(args).toEqual([60000]);
    });

    it('create inserts correct parameters', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 10 }] });
        const repo = installationStore;
        const id = await repo.create('site-1', 'uuid-1', 456, { name: 'test' }, 'token-abc');
        expect(id).toBe(10);
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('INSERT INTO "TrmnlInstallation"'),
            ['site-1', 'uuid-1', 456, { name: 'test' }, expect.stringMatching(/^enc:v1:test:/), null, expect.stringMatching(/^[a-f0-9]{64}$/), null]
        );
    });

    it('reads encrypted and legacy credentials and hides the fingerprint', async () => {
        const { encryptSecret } = await import('@/lib/token-crypto');
        const encrypted = encryptSecret('secret', 'TrmnlInstallation:access_token');
        queryMock.mockResolvedValueOnce({ rows: [{ id: 1, access_token: encrypted, refresh_token: 'legacy', access_token_fp: 'digest' }] });
        expect(await installationStore.findByUuid('uuid', { includeTokens: true })).toEqual({ id: 1, access_token: 'secret', refresh_token: 'legacy' });
    });

    it('upsertSettings saves settings payload', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 12 }] });
        const repo = installationStore;
        await repo.upsertSettings('uuid-1', 'site-1', { a: 1 }, 'installer');
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('WHERE uuid = $1 AND installed_by_user_id = $4'),
            ['uuid-1', 'site-1', { a: 1 }, 'installer']
        );
    });

    it('updateWebhookMetadata updates only metadata when id, uuid, and site_id still match', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 1 }] });
        const repo = installationStore;
        const ok = await repo.updateWebhookMetadata(1, 'uuid-1', 'site-1', 55, { screens: [] });
        expect(ok).toBe(true);
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringMatching(/UPDATE "TrmnlInstallation"\s+SET plugin_setting_id = COALESCE\(\$4, plugin_setting_id\),\s+json = \$5\s+WHERE id = \$1\s+AND uuid = \$2\s+AND site_id = \$3\s+RETURNING id/),
            [1, 'uuid-1', 'site-1', 55, { screens: [] }]
        );

        queryMock.mockResolvedValueOnce({ rows: [] });
        const stale = await repo.updateWebhookMetadata(1, 'uuid-1', 'site-1', 55, { screens: [] });
        expect(stale).toBe(false);
    });

    it('updateJson updates settings config', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = installationStore;
        await repo.updateJson(42, { cfg: true });
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('UPDATE "TrmnlInstallation" SET json = $1 WHERE id = $2'),
            [{ cfg: true }, 42]
        );
    });

    it('updateCarouselIndex updates only the carousel_index key inside json column', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = installationStore;
        await repo.updateCarouselIndex(42, 2);
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('UPDATE "TrmnlInstallation" SET json = jsonb_set(COALESCE(json, \'{}\'::jsonb), \'{carousel_index}\', to_jsonb($1::int), true) WHERE id = $2'),
            [2, 42]
        );
    });

    it('discards the connection after rollback failure and preserves the claim error', async () => {
        const failure = new Error('claim failed');
        const client = {
            query: vi.fn().mockResolvedValueOnce({}).mockResolvedValueOnce({})
                .mockRejectedValueOnce(failure).mockRejectedValueOnce(new Error('rollback failed')),
            release: vi.fn(),
        };
        connect.mockResolvedValueOnce(client);
        const repo = installationStore;
        await expect(repo.claimPendingById(5, 'device', 99, {})).rejects.toBe(failure);
        expect(client.query).toHaveBeenNthCalledWith(1, 'BEGIN ISOLATION LEVEL READ COMMITTED');
        expect(client.query).toHaveBeenLastCalledWith('ROLLBACK');
        expect(client.release).toHaveBeenCalledWith(true);
    });

    it('create with allowedExistingSiteIds enforces site_id ownership in ON CONFLICT WHERE and returns null when rejected', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = installationStore;
        const id = await repo.create('site-a', 'uuid-b', 10, {}, 'tok-a', 'user-a', {
            allowedExistingSiteIds: ['site-a']
        });
        expect(id).toBeNull();
        expect(queryMock).toHaveBeenCalledWith(
            expect.stringContaining('"TrmnlInstallation".site_id = ANY($8::text[])'),
            ['site-a', 'uuid-b', 10, {}, expect.stringMatching(/^enc:v1:test:/), 'user-a', expect.stringMatching(/^[a-f0-9]{64}$/), ['site-a']]
        );
    });

    it('guards deletion against replacement after authentication', async () => {
        queryMock.mockResolvedValueOnce({ rows: [{ id: 9, access_token: 'old' }] })
            .mockResolvedValueOnce({ rowCount: 0 });
        expect(await installationStore.deleteIfTokenMatches('display', 'old')).toBe(false);
        expect(queryMock).toHaveBeenLastCalledWith(
            expect.stringContaining('WHERE id = $1 AND uuid = $2 AND access_token = $3'), [9, 'display', 'old']
        );
    });

});

describe('installationStore.findByUuidWithSite', () => {
    beforeEach(() => {
        queryMock.mockReset();
        connect.mockReset();
        process.env.TOKEN_ENCRYPTION_KEYS = `test:${Buffer.alloc(32, 1).toString('base64')}`;
        process.env.TOKEN_FINGERPRINT_KEY = Buffer.alloc(32, 2).toString('base64');
    });

    it.each(['wrong', 'signed.management.jwt', 'enc:v1:missing:invalid:invalid'])(
        'does not load home data or delete a display on credential mismatch (%s)', async stored => {
            queryMock.mockResolvedValue({ rows: [{ id: 1, site_id: 'home', access_token: stored }] });
            const repo = installationStore;
            expect(await repo.findByUuidWithSite('display', { includeTokens: true, deviceToken: 'other' })).toBeUndefined();
            expect(await repo.deleteIfTokenMatches('display', 'other')).toBe(false);
            expect(queryMock).toHaveBeenCalledTimes(2);
        },
    );

    it('returns installation + site when both exist', async () => {
        // First query: findByUuid
        queryMock.mockResolvedValueOnce({
            rows: [{ id: 1, uuid: 'u-1', site_id: 'site-1', plugin_setting_id: null, created_at: new Date(), json: {}, access_token: 'device-token' }]
        });
        // Second/third queries: SiteRepo.getSite -> loadSitesFromDB
        // (site scalars query, then the tariff tree query)
        queryMock.mockResolvedValueOnce({
            rows: [{
                id: 'site-1', user_id: 'u', name: 'Home', utility: null,
                updated: new Date(), installed: new Date(), timezone: 'America/Chicago',
                billing_start_day: 1, timezone_display_mode: null,
                access_token: 'a', refresh_token: 'r', auth_status: 'active',
            }]
        });
        queryMock.mockResolvedValueOnce({ rows: [] });

        const repo = installationStore;
        const result = await repo.findByUuidWithSite('u-1', { includeTokens: true, deviceToken: 'device-token' });
        expect(result?.installation.uuid).toBe('u-1');
        expect(result?.installation).not.toHaveProperty('access_token');
        expect(result?.site.id).toBe('site-1');
        expect(result?.site.access_token).toBe('a');
    });

    it('returns undefined when installation not found', async () => {
        queryMock.mockResolvedValueOnce({ rows: [] });
        const repo = installationStore;
        const result = await repo.findByUuidWithSite('missing');
        expect(result).toBeUndefined();
    });

    it('returns undefined when site disappears', async () => {
        queryMock
            .mockResolvedValueOnce({ rows: [{ id: 1, uuid: 'u-1', site_id: 'orphan' }] })
            .mockResolvedValueOnce({ rows: [] })
            .mockResolvedValueOnce({ rows: [] });
        const repo = installationStore;
        const result = await repo.findByUuidWithSite('u-1');
        expect(result).toBeUndefined();
    });
});
