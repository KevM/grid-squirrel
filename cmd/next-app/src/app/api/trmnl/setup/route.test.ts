import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    logEvent: vi.fn(),
    verifySiteAccess: vi.fn(),
    getCurrentUser: vi.fn(),
    getAuthorizedSiteIds: vi.fn(),
    isUserAdmin: vi.fn(),
    getSite: vi.fn(),
    exchangeCodeForToken: vi.fn(),
    getInstallationByUuid: vi.fn(),
    createInstallation: vi.fn(),
    withRequestContext: vi.fn((fn: () => unknown) => fn()),
}));

vi.mock('@/lib/observability', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/observability')>(),
    logEvent: mocks.logEvent,
}));
vi.mock('@/lib/emergency-controls', () => ({ isPaused: vi.fn(async () => false) }));
vi.mock('@/lib/auth-checks', () => ({
    verifySiteAccess: mocks.verifySiteAccess,
    getCurrentUser: mocks.getCurrentUser,
    getAuthorizedSiteIds: mocks.getAuthorizedSiteIds,
    isUserAdmin: mocks.isUserAdmin,
}));

vi.mock('@/lib/site-repo', () => ({
    SiteRepo: class {
        getSite = mocks.getSite;
    }
}));

vi.mock('@/features/trmnl/server/trmnl-service', () => ({
    TrmnlService: class {
        exchangeCodeForToken = mocks.exchangeCodeForToken;
        getInstallationByUuid = mocks.getInstallationByUuid;
        createInstallation = mocks.createInstallation;
    }
}));

vi.mock('@/lib/request-context', () => ({
    withRequestContext: mocks.withRequestContext
}));

import { TrmnlPluginConflictError } from '@/features/trmnl/server/trmnl-installation-repo';
import { POST } from './route';

describe('POST /api/trmnl/setup', () => {
    const origEnv = process.env;

    beforeEach(() => {
        vi.clearAllMocks();
        mocks.getCurrentUser.mockResolvedValue({ id: 'installer-1' });
        mocks.isUserAdmin.mockResolvedValue(false);
        mocks.getAuthorizedSiteIds.mockResolvedValue(['site-1']);
        mocks.getInstallationByUuid.mockResolvedValue(null);
        mocks.createInstallation.mockResolvedValue(1);
        process.env = { ...origEnv, TRMNL_CLIENT_ID: 'client-id-123' };
        delete process.env.TRMNL_CLIENT_SECRET;
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        process.env = origEnv;
    });

    it('returns 500 when the TRMNL client ID is missing', async () => {
        delete process.env.TRMNL_CLIENT_ID;

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({ code: 'oauth-code', site_id: 'site-1' })
        });
        const res = await POST(req);
        expect(res.status).toBe(500);
        const data = await res.json();
        expect(data.error).toContain('Missing TRMNL client ID');
        expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
    });

    it.each(['   ', ['code'], 123])('rejects invalid codes before form encoding (%j)', async code => {
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', body: JSON.stringify({ code, site_id: 'site-1' }),
        }));
        expect(res.status).toBe(400);
        expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
    });

    it('refuses to create an unclaimable setup without an installation token', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValueOnce({ access_token: ' ' });
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', body: JSON.stringify({ code: 'fixture', site_id: 'site-1' }),
        }));
        expect(res.status).toBe(500);
        expect(mocks.createInstallation).not.toHaveBeenCalled();
    });

    it('keeps exchange failures out of setup responses and logs', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockRejectedValueOnce(Object.assign(new Error('private-fixture'), { status: 401 }));
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', body: JSON.stringify({ code: 'fixture', site_id: 'site-1' }),
        }));
        expect(res.status).toBe(500);
        expect((await res.text()).includes('private-fixture')).toBe(false);
        const fields = mocks.logEvent.mock.calls.find(args => args[1] === 'trmnl.setup.failed')?.[2];
        expect(fields?.errorStatus === 401 && fields.errorName === 'Error').toBe(true);
        expect(Object.keys(fields ?? {}).sort().join(',')).toBe('errorName,errorStatus');
    });

    it.each(['https://other.example', 'null'])('rejects cross-origin setup from %s before exchange', async origin => {
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', headers: { origin },
            body: JSON.stringify({ code: 'fixture', site_id: 'site-1' }),
        }));
        expect(res.status).toBe(403);
        expect(mocks.verifySiteAccess).not.toHaveBeenCalled();
        expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
    });

    it('returns 403 when site_id is unauthorized before token exchange', async () => {
        mocks.verifySiteAccess.mockResolvedValue(false);

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({ code: 'oauth-code', site_id: 'unauthorized-site' })
        });
        const res = await POST(req);
        expect(res.status).toBe(403);
        expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
    });

    it('returns 404 when site does not exist', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getAuthorizedSiteIds.mockResolvedValue(['nonexistent-site']);
        mocks.getSite.mockResolvedValue(null);

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({ code: 'oauth-code', site_id: 'nonexistent-site' })
        });
        const res = await POST(req);
        expect(res.status).toBe(404);
        expect(mocks.exchangeCodeForToken).not.toHaveBeenCalled();
    });

    it('rejects setup when body UUID hint does not match provider UUID (device A code cannot change device B)', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'device-a-token',
            user_uuid: 'device-a-uuid'
        });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code-device-a',
                site_id: 'site-1',
                uuid: 'device-b-uuid'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(403);
        expect(mocks.createInstallation).not.toHaveBeenCalled();
    });

    it.each([true, false])('rejects cross-home reassignment even with admin role %s', async admin => {
        mocks.isUserAdmin.mockResolvedValue(admin);
        mocks.verifySiteAccess.mockImplementation(async (siteId: string) => siteId === 'site-attacker');
        mocks.getAuthorizedSiteIds.mockResolvedValue(['site-attacker']);
        mocks.getSite.mockResolvedValue({ id: 'site-attacker' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'attacker-token',
            user_uuid: 'device-b-uuid'
        });
        mocks.getInstallationByUuid.mockResolvedValue({
            id: 42,
            uuid: 'device-b-uuid',
            site_id: 'site-victim',
            access_token: 'victim-token'
        });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-attacker',
                uuid: 'device-b-uuid'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(403);
        expect(mocks.createInstallation).not.toHaveBeenCalled();
    });

    it('returns a generic 409 for a verified UUID with a reserved plugin ID', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValueOnce({
            access_token: 'opaque', user_uuid: 'display', plugin_setting_id: 42,
        });
        mocks.getInstallationByUuid.mockResolvedValueOnce(null);
        mocks.createInstallation.mockRejectedValueOnce(new TrmnlPluginConflictError());
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', body: JSON.stringify({ code: 'fixture', site_id: 'site-1' }),
        }));
        expect(res.status).toBe(409);
        expect(await res.json()).toEqual({ error: 'TRMNL installation conflict' });
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'trmnl.setup.plugin-conflict');
    });

    it('returns 403 when concurrent write ownership guard rejects overwrite', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getAuthorizedSiteIds.mockResolvedValue(['site-1']);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'access-token-1',
            user_uuid: 'device-b-uuid',
            plugin_setting_id: 42,
        });
        mocks.getInstallationByUuid.mockResolvedValue(null);
        mocks.createInstallation.mockResolvedValue(null);

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-1',
                uuid: 'device-b-uuid'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(403);
    });

    it.each([null, 42])('persists only the provider plugin ID (%s) for a verified UUID', async providerId => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'opaque', user_uuid: 'display', plugin_setting_id: providerId,
        });
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({ code: 'code', site_id: 'site-1', plugin_setting_id: providerId ? null : 999 }),
        }));
        expect(res.status).toBe(200);
        expect(mocks.createInstallation.mock.calls[0][2]).toBe(providerId);
    });

    it('allows legitimate setup when body UUID hint matches provider UUID and relinking across owned sites', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getAuthorizedSiteIds.mockResolvedValue(['site-1', 'site-2']);
        mocks.getSite.mockResolvedValue({ id: 'site-2' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'access-token-2',
            user_uuid: 'uuid-from-token'
        });
        mocks.getInstallationByUuid.mockResolvedValue({
            id: 10,
            installed_by_user_id: 'installer-1',
            uuid: 'uuid-from-token',
            site_id: 'site-1'
        });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-2',
                uuid: 'uuid-from-token'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        expect(mocks.createInstallation).toHaveBeenCalledWith(
            'site-2',
            'uuid-from-token',
            null,
            expect.any(Object),
            'access-token-2',
            'installer-1',
            { allowedExistingSiteIds: ['site-1', 'site-2'] }
        );
    });

    it('extracts UUID from JWT payload when missing in token response', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });

        // Build valid JWT header.payload.signature
        const payloadJson = JSON.stringify({ user_uuid: 'uuid-from-jwt' });
        const base64Payload = Buffer.from(payloadJson).toString('base64url');
        const mockJwt = `eyJhbGciOiJIUzI1NiJ9.${base64Payload}.signature`;

        mocks.exchangeCodeForToken.mockResolvedValue({ access_token: mockJwt });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({ code: 'oauth-code', site_id: 'site-1' })
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        expect(mocks.createInstallation).toHaveBeenCalledWith(
            'site-1',
            'uuid-from-jwt',
            null,
            expect.any(Object),
            mockJwt,
            'installer-1',
            { allowedExistingSiteIds: ['site-1'] }
        );
    });

    it('returns conflict when a verified plugin ID is already reserved', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValueOnce({ access_token: 'opaque', plugin_setting_id: 42 });
        mocks.createInstallation.mockResolvedValueOnce(null);
        const res = await POST(new Request('http://localhost/api/trmnl/setup', {
            method: 'POST', body: JSON.stringify({ code: 'fixture', site_id: 'site-1' }),
        }));
        expect(res.status).toBe(409);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'trmnl.setup.plugin-conflict');
        expect(mocks.logEvent).not.toHaveBeenCalledWith('info', 'trmnl.setup.pending-verified');
    });

    it('creates pending_webhook installation when UUID discovery fails but provider returns plugin_setting_id', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({
            access_token: 'opaque-access-token',
            plugin_setting_id: 42
        });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            headers: { Origin: 'http://localhost' },
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-1',
                plugin_setting_id: '42'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(mocks.exchangeCodeForToken).toHaveBeenCalledWith('oauth-code');
        expect(data.status).toBe('pending_webhook');
        expect(mocks.createInstallation).toHaveBeenCalledWith(
            'site-1',
            null,
            42,
            expect.any(Object),
            'opaque-access-token',
            'installer-1',
            { pluginSettingIdVerified: true }
        );
    });

    it('ignores unverified browser plugin_setting_id hint when UUID discovery fails (creates pending_loose)', async () => {
        // The exchange is mocked. No account API lookup should follow it.
        const outbound = vi.fn();
        vi.stubGlobal('fetch', outbound);
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({ access_token: 'opaque-access-token' });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-1',
                plugin_setting_id: '999'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(outbound).not.toHaveBeenCalled();
        expect(data.status).toBe('pending_loose');
        expect(mocks.createInstallation).toHaveBeenCalledWith(
            'site-1',
            null,
            null,
            expect.any(Object),
            'opaque-access-token',
            'installer-1'
        );
    });

    it('creates pending_loose installation when UUID discovery fails and no plugin_setting_id exists', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({ access_token: 'opaque-access-token' });

        const req = new Request('http://localhost/api/trmnl/setup', {
            method: 'POST',
            body: JSON.stringify({
                code: 'oauth-code',
                site_id: 'site-1'
            })
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.status).toBe('pending_loose');
        expect(mocks.createInstallation).toHaveBeenCalledWith(
            'site-1',
            null,
            null,
            expect.any(Object),
            'opaque-access-token',
            'installer-1'
        );
    });

    it('does not produce NaN or accept partially numeric strings for plugin_setting_id', async () => {
        mocks.verifySiteAccess.mockResolvedValue(true);
        mocks.getSite.mockResolvedValue({ id: 'site-1' });
        mocks.exchangeCodeForToken.mockResolvedValue({ access_token: 'opaque-access-token' });

        for (const badId of ['invalid-non-numeric', '42abc', 'abc42']) {
            vi.clearAllMocks();
            const req = new Request('http://localhost/api/trmnl/setup', {
                method: 'POST',
                body: JSON.stringify({
                    code: 'oauth-code',
                    site_id: 'site-1',
                    plugin_setting_id: badId
                })
            });
            const res = await POST(req);
            expect(res.status).toBe(200);
            const data = await res.json();
            expect(data.status).toBe('pending_loose');
            expect(mocks.createInstallation).toHaveBeenCalledWith(
                'site-1',
                null,
                null,
                expect.any(Object),
                'opaque-access-token',
                'installer-1'
            );
        }
    });
});
