import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    reauth: vi.fn(),
    logSessionRejection: vi.fn(),
    redirect: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
    getDefaultSiteId: vi.fn(),
    getCurrentUser: vi.fn(),
    isUserAdmin: vi.fn(),
    getSite: vi.fn(),
    getById: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({
    getDefaultSiteId: m.getDefaultSiteId,
    getCurrentUser: m.getCurrentUser,
    isUserAdmin: m.isUserAdmin,
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = m.getSite; } }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getById = m.getById; } }));
vi.mock('@/lib/tesla-client-factory', () => ({ createTeslaClientForUser: vi.fn().mockResolvedValue(null) }));

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/observability', () => ({
    observePage: <A extends unknown[], R>(_route: string, handler: (...args: A) => Promise<R>) => handler,
    logSessionRejection: m.logSessionRejection,
}));
vi.mock('next/navigation', () => ({ redirect: m.redirect }));

import { SignInRequired } from '@/components/auth/SignInRequired';
import ProfilePage from './page';

beforeEach(() => { vi.stubEnv('ACCOUNTS_SIGN_IN', 'off'); });
afterEach(() => { vi.unstubAllEnvs(); });

describe('/profile sign-in', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('shows the sign-in screen for a reason, without redirecting', async () => {
        m.reauth.mockResolvedValue('signed-out');
        const tree = await ProfilePage();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'signed-out', callbackPath: '/profile' } });
        expect(m.redirect).not.toHaveBeenCalled();
    });

    it('logs a missing-cookie rejection when the viewer is signed out', async () => {
        m.reauth.mockResolvedValue('signed-out');
        await ProfilePage();
        expect(m.logSessionRejection).toHaveBeenCalledWith('missing-cookie');
    });
});

describe('/profile routing', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.reauth.mockResolvedValue(null);
        m.getDefaultSiteId.mockResolvedValue('s1');
        m.getSite.mockResolvedValue({ id: 's1', name: 'Home' });
        m.getCurrentUser.mockResolvedValue({ id: 'u1' });
        m.getById.mockResolvedValue({ id: 'u1', email: null, tesla_email: null });
        m.isUserAdmin.mockResolvedValue(false);
    });

    it('redirects to the account page before checking sites or auth when enabled', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        await expect(ProfilePage()).rejects.toThrow('REDIRECT:/account');
        expect(m.reauth).not.toHaveBeenCalled();
        expect(m.getDefaultSiteId).not.toHaveBeenCalled();
    });

    it('keeps the original profile when disabled', async () => {
        expect(await ProfilePage()).toMatchObject({ props: { children: expect.arrayContaining([
            expect.objectContaining({ props: expect.objectContaining({ title: 'User Profile' }) }),
        ]) } });
    });

    it('keeps redirecting accounts without sites when disabled', async () => {
        m.getDefaultSiteId.mockResolvedValue(null);
        await expect(ProfilePage()).rejects.toThrow('REDIRECT:/products');
    });
});
