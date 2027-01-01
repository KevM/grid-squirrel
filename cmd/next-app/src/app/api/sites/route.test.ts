import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => {
    const getSite = vi.fn();
    const getAuthorizedSites = vi.fn();
    const getInstallationByUuid = vi.fn();
    const cookies = vi.fn();
    const verifyTrmnlToken = vi.fn();
    return {
        notices: vi.fn(),
        getSite,
        getAuthorizedSites,
        getInstallationByUuid,
        cookies,
        verifyTrmnlToken
    };
});

vi.mock('@/lib/auth-jwt', () => ({ verifySiteToken: () => ({ sub: 'viewer', sv: 3 }) }));
vi.mock('@/lib/home-admin-request', () => ({ assignedHomeNotices: mocks.notices }));
vi.mock('@/lib/emergency-controls', () => ({ isPaused: vi.fn(async () => false) }));
vi.mock('next/headers', () => ({
    cookies: mocks.cookies
}));

vi.mock('@/lib/energy-repo', () => ({
    EnergyRepo: class {
        getSite = mocks.getSite;
    }
}));

vi.mock('@/lib/site-service', () => ({
    SiteService: class {
        getAuthorizedSites = mocks.getAuthorizedSites;
    }
}));

vi.mock('@/features/trmnl/server/trmnl-auth', () => ({
    verifyTrmnlToken: mocks.verifyTrmnlToken
}));

vi.mock('@/features/trmnl/server/trmnl-service', () => ({
    TrmnlService: class {
        getInstallationByUuid = mocks.getInstallationByUuid;
    }
}));

import { GET } from './route';

describe('/api/sites', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.notices.mockResolvedValue(new Map());
        mocks.cookies.mockResolvedValue({
            get: vi.fn().mockReturnValue({ value: 'site-token' })
        });
        mocks.getAuthorizedSites.mockResolvedValue([
            { id: 'site-1', name: 'Home', utility: 'Portland General Electric', billing_start_day: 1, billing_start_day_confirmed_at: null }
        ]);
    });

    it('limits assignment notices to the verified viewer and returned sites', async () => {
        mocks.notices.mockResolvedValue(new Map([['site-1', 'opaque'], ['other', 'hidden']]));
        const response = await GET(new Request('http://localhost/api/sites'));
        expect(mocks.notices).toHaveBeenCalledWith(['site-1'], { id: 'viewer', sessionVersion: 3 });
        expect(response.headers.get('cache-control')).toContain('no-store');
        expect(await response.json()).toMatchObject([{ homeAdminNoticeKey: 'opaque' }]);
    });

    it('omits personal notices on display requests even with a cookie', async () => {
        const response = await GET(new Request('http://localhost/api/sites?uuid=display', {
            headers: { Authorization: 'Bearer device' },
        }));
        expect(mocks.notices).not.toHaveBeenCalled();
        expect((await response.json())[0]).not.toHaveProperty('homeAdminNoticeKey');
    });

    it('keeps the site list available on notice lookup failure', async () => {
        mocks.notices.mockRejectedValueOnce(new Error('lookup failed'));
        const response = await GET(new Request('http://localhost/api/sites'));
        expect(await response.json()).toMatchObject([{ id: 'site-1' }]);
    });

    it('returns utility from the normalized Site column without requesting site json', async () => {
        const response = await GET(new Request('http://localhost/api/sites'));
        const body = await response.json();

        expect(mocks.getAuthorizedSites).toHaveBeenCalledWith();
        expect(body).toEqual([
            { id: 'site-1', name: 'Home', utility: 'Portland General Electric', billingDay: 1, billingDayConfirmed: false }
        ]);
    });

    it('reports a chosen billing day as confirmed', async () => {
        mocks.getAuthorizedSites.mockResolvedValue([
            { id: 'site-2', name: 'Cabin', utility: null, billing_start_day: 31, billing_start_day_confirmed_at: new Date('2026-11-01T00:00:00Z') }
        ]);

        const body = await (await GET(new Request('http://localhost/api/sites'))).json();

        expect(body).toEqual([
            { id: 'site-2', name: 'Cabin', utility: 'Unknown Utility', billingDay: 31, billingDayConfirmed: true }
        ]);
    });

    it('treats a missing or zero billing day as day 1', async () => {
        mocks.getAuthorizedSites.mockResolvedValue([{ id: 'site-3', name: 'X', billing_start_day: 0 }]);

        const body = await (await GET(new Request('http://localhost/api/sites'))).json();

        expect(body[0]).toMatchObject({ billingDay: 1, billingDayConfirmed: false });
    });

    it('returns 401 when site authorization rejects a revoked user', async () => {
        mocks.getAuthorizedSites.mockRejectedValue(new Error('Unauthorized: Revoked or inactive user'));

        const response = await GET(new Request('http://localhost/api/sites'));
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'Unauthorized' });
    });

    it.each([new Error('internal detail'), null])('keeps unexpected failures out of responses and logs (%#)', async failure => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        try {
            mocks.getAuthorizedSites.mockRejectedValueOnce(failure);
            const response = await GET(new Request('http://localhost/api/sites'));

            expect(response.status).toBe(500);
            expect(await response.text() === JSON.stringify({ error: 'Failed to fetch sites' })).toBe(true);
            expect(log.mock.calls.length === 1 && log.mock.calls[0].length === 1
                && log.mock.calls[0][0] === 'Failed to fetch sites').toBe(true);
        } finally {
            log.mockRestore();
        }
    });

    it('keeps an authorized user with no sites as a valid empty response', async () => {
        mocks.getAuthorizedSites.mockResolvedValue([]);

        const response = await GET(new Request('http://localhost/api/sites'));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual([]);
    });
});
