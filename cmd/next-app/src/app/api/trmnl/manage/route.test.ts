import { beforeEach, describe, expect, it, vi } from 'vitest';
import { GET, POST } from './route';

const state = vi.hoisted(() => ({
    viewer: 'owner',
    homes: ['home'],
    save: vi.fn(async () => 1),
    installed: true,
}));
vi.mock('@/lib/trmnl-auth', () => ({ verifyTrmnlToken: async () => ({ sub: 'device' }) }));
vi.mock('@/lib/emergency-controls', () => ({ isPaused: async () => false }));
vi.mock('@/lib/auth-checks', () => ({
    getCurrentUser: async () => state.viewer ? { id: state.viewer } : null,
    getAuthorizedSiteIds: async () => state.homes,
}));
vi.mock('@/lib/trmnl-service', () => ({
    TrmnlService: class {
        async getInstallationByUuid() {
            return state.installed ? { site_id: 'home', installed_by_user_id: 'owner', plugin_setting_id: 42 } : undefined;
        }
    },
}));
vi.mock('@/lib/trmnl-installation-repo', () => ({
    TrmnlInstallationRepo: class { upsertSettings = state.save; },
}));

const read = () => GET(new Request('https://example.test/manage?uuid=device'));
const write = (site = 'home') => POST(new Request('https://example.test/manage', {
    method: 'POST', body: JSON.stringify({ uuid: 'device', site_id: site, component_screens: ['solar_overview'] }),
}));

describe('installer-only settings', () => {
    beforeEach(() => {
        state.viewer = 'owner';
        state.installed = true;
        state.homes = ['home'];
        state.save.mockClear();
    });
    it('denies device-only reads even when the device still exists', async () => {
        state.viewer = '';
        const request = new Request('https://example.test/manage?uuid=device', {
            headers: { Authorization: `Bearer ${crypto.randomUUID()}` },
        });
        expect((await GET(request)).status).toBe(401);
    });
    it('allows the installer to read and update an existing device', async () => {
        expect((await read()).status).toBe(200);
        expect((await write()).status).toBe(200);
        expect(state.save).toHaveBeenCalledTimes(1);
    });
    it.each(['other', ''])('denies a different or absent member', async viewer => {
        state.viewer = viewer;
        expect((await read()).status).toBe(viewer ? 403 : 401);
        expect((await write()).status).toBe(viewer ? 403 : 401);
        expect(state.save).not.toHaveBeenCalled();
    });
    it('rejects reassignment outside membership and recreation after cleanup', async () => {
        expect((await write('other')).status).toBe(403);
        state.homes = [];
        expect((await read()).status).toBe(403);
        expect((await write()).status).toBe(403);
        state.homes = ['home'];
        state.installed = false;
        expect((await write()).status).toBe(403);
        expect(state.save).not.toHaveBeenCalled();
    });
});
