import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { signSiteToken, verifySiteToken } from './auth-jwt';
import { issueWebSession, safeCallbackPath } from './web-session';

const mocks = vi.hoisted(() => ({
    reconcile: vi.fn(),
    cookieSet: vi.fn(),
    cookies: vi.fn(),
    cookieDelete: vi.fn(),
    cookieGet: vi.fn(),
    getAuthState: vi.fn(),
    getSitesForUser: vi.fn(),
    logEvent: vi.fn(),
    isSessionRevoked: vi.fn(),
}));

vi.mock('./site-membership-daily', () => ({ reconcilePreviewSignIn: mocks.reconcile }));
vi.mock('./session-revocation-repo', () => ({ isSessionRevoked: mocks.isSessionRevoked }));

vi.mock('next/headers', () => ({ cookies: mocks.cookies }));

vi.mock('./user-repo', () => ({
    UserRepo: class {
        getAuthState = mocks.getAuthState;
    },
}));

vi.mock('./site-repo', () => ({
    SiteRepo: class {
        getSitesForUser = mocks.getSitesForUser;
    },
}));

vi.mock('./observability', () => ({
    accountFingerprint: (userId: string) => `fp-${userId}`,
    logEvent: mocks.logEvent,
    logSessionRejection: vi.fn(),
}));

function issuedToken(): string {
    const call = mocks.cookieSet.mock.calls.find(([name]) => name === 'site_auth');
    if (!call) throw new Error('site_auth was not set');
    return call[1] as string;
}

describe('issueWebSession', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.cookies.mockResolvedValue({ set: mocks.cookieSet, delete: mocks.cookieDelete, get: mocks.cookieGet });
        mocks.cookieGet.mockReturnValue(undefined);
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 3, roles: ['user'] });
        mocks.getSitesForUser.mockResolvedValue([{ id: 's1' }, { id: 's2' }]);
        mocks.isSessionRevoked.mockResolvedValue(false);
    });

    it.each(['email', 'passkey', 'tesla', 'carry-over'] as const)('checks Preview access before issuing %s claims only on fresh account sign-in', async method => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        try {
            await issueWebSession('user-1', new Request('https://pwusage.test/x'), method);
            if (method === 'email' || method === 'passkey') {
                expect(mocks.reconcile).toHaveBeenCalledWith('user-1');
                expect(mocks.reconcile).toHaveBeenCalledBefore(mocks.getSitesForUser);
            } else {
                expect(mocks.reconcile).not.toHaveBeenCalled();
            }
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it.each(['email', 'passkey'] as const)('rejects %s sign-in revoked during Preview reconciliation', async method => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        try {
            mocks.reconcile.mockImplementationOnce(async () => {
                mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
            });
            expect(await issueWebSession('user-1', new Request('https://pwusage.test/x'), method)).toBe(false);
            expect(mocks.cookieSet).not.toHaveBeenCalled();
        } finally {
            vi.unstubAllEnvs();
        }
    });

    it('clears a leftover connect notice so a new session starts clean', async () => {
        await issueWebSession('user-1', new Request('https://pwusage.test/x'), 'email');
        expect(mocks.cookieDelete).toHaveBeenCalledWith('connect_notice');
    });

    it('sets site_auth with the account\'s current session_version and sites', async () => {
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'tesla');

        expect(mocks.cookieSet).toHaveBeenCalledWith('site_auth', expect.any(String), expect.objectContaining({
            httpOnly: true,
            path: '/',
            sameSite: 'lax',
            maxAge: 7 * 24 * 60 * 60,
            secure: true,
        }));
        expect(verifySiteToken(issuedToken())).toMatchObject({
            sites: ['s1', 's2'],
            roles: ['user'],
            sub: 'user-1',
            sv: 3,
        });
    });

    it('issues a session for an account with no sites', async () => {
        mocks.getSitesForUser.mockResolvedValue([]);

        await issueWebSession('email-only-user', new NextRequest('https://pwusage.test/login'), 'email');

        expect(verifySiteToken(issuedToken())).toMatchObject({ sites: [], sub: 'email-only-user' });
    });

    it('signs the claims it is given instead of the DB sites and roles, still stamping the DB session_version', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 5, roles: ['user'] });

        await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'tesla', {
            siteIds: ['from-login'],
            roles: ['admin'],
        });

        expect(mocks.getSitesForUser).not.toHaveBeenCalled();
        expect(verifySiteToken(issuedToken())).toMatchObject({
            sites: ['from-login'],
            roles: ['admin'],
            sv: 5,
        });
    });

    it('continuing a session at the current version stamps that version', async () => {
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'tesla',
            { siteIds: ['s1'], roles: ['user'] }, { continuingSessionVersion: 3 });
        expect(issued).toBe(true);
        expect(verifySiteToken(issuedToken())).toMatchObject({ sub: 'user-1', sv: 3 });
    });

    it('a continued session keeps the current cookie\'s sid and sign-in time, so sign-out still ends every host', async () => {
        const originalIat = Math.floor(Date.now() / 1000) - 2 * 24 * 60 * 60;
        mocks.cookieGet.mockReturnValue({ value: signSiteToken(['s1'], ['user'], 'user-1', originalIat, 3, 'shared-sid') });
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/auth/tesla-callback'), 'tesla',
            { siteIds: ['s1'], roles: ['user'] }, { continuingSessionVersion: 3 });
        expect(verifySiteToken(issuedToken())).toMatchObject({ sid: 'shared-sid', orig_iat: originalIat, sv: 3 });
    });

    it('a continued session does not take the sid of another account\'s cookie', async () => {
        mocks.cookieGet.mockReturnValue({ value: signSiteToken(['s9'], ['user'], 'user-2', undefined, 3, 'other-sid') });
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/auth/tesla-callback'), 'tesla',
            { siteIds: ['s1'], roles: ['user'] }, { continuingSessionVersion: 3 });
        expect(verifySiteToken(issuedToken())?.sid).not.toBe('other-sid');
    });

    it('a fresh sign-in never reuses the current cookie\'s sid', async () => {
        mocks.cookieGet.mockReturnValue({ value: signSiteToken(['s1'], ['user'], 'user-1', undefined, 3, 'old-sid') });
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'email');
        expect(verifySiteToken(issuedToken())?.sid).not.toBe('old-sid');
    });

    it('signs with the given session id and original issue time, so the sid and absolute cap carry over', async () => {
        const originalIat = Math.floor(Date.now() / 1000) - 3 * 24 * 60 * 60;
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'carry-over',
            undefined, { continuingSessionVersion: 3, sessionId: 'old-host-sid', originalIat });
        expect(verifySiteToken(issuedToken())).toMatchObject({ sid: 'old-host-sid', orig_iat: originalIat });
    });

    it('does not carry over a session whose sid was signed out (POST /logout) meanwhile', async () => {
        mocks.isSessionRevoked.mockResolvedValue(true);
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'carry-over',
            undefined, { continuingSessionVersion: 3, sessionId: 'old-host-sid', originalIat: Math.floor(Date.now() / 1000) });
        expect(issued).toBe(false);
        expect(mocks.isSessionRevoked).toHaveBeenCalledWith('old-host-sid');
        expect(mocks.cookieSet).not.toHaveBeenCalled();
        expect(mocks.logEvent).not.toHaveBeenCalled();
    });

    it('does not carry over a session for an account deactivated meanwhile', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: false, sessionVersion: 3, roles: ['user'] });
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'carry-over',
            undefined, { continuingSessionVersion: 3, sessionId: 'old-host-sid', originalIat: Math.floor(Date.now() / 1000) });
        expect(issued).toBe(false);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it('does not continue a session without a sid (legacy carry-over row) for a deactivated account', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: false, sessionVersion: 3, roles: ['user'] });
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'carry-over',
            undefined, { continuingSessionVersion: 3 });
        expect(issued).toBe(false);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it('does not continue a session for a deleted account', async () => {
        mocks.getAuthState.mockResolvedValue(null);
        mocks.getSitesForUser.mockResolvedValue([]);
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'carry-over',
            undefined, { continuingSessionVersion: 0 });
        expect(issued).toBe(false);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it('does not carry over a session past its 90-day absolute cap (returns false, does not throw)', async () => {
        const originalIat = Math.floor(Date.now() / 1000) - 91 * 24 * 60 * 60;
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/x'), 'carry-over',
            undefined, { continuingSessionVersion: 3, sessionId: 'old-host-sid', originalIat });
        expect(issued).toBe(false);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it('never upgrades a revoked session: a version that moved on issues nothing', async () => {
        const issued = await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'tesla',
            { siteIds: ['s1'], roles: ['user'] }, { continuingSessionVersion: 2 });
        expect(issued).toBe(false);
        expect(mocks.cookieSet).not.toHaveBeenCalled();
    });

    it('logs the method, the account fingerprint and the site count without the raw user id', async () => {
        await issueWebSession('user-1', new NextRequest('https://pwusage.test/login'), 'passkey');

        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.session.issued', {
            method: 'passkey',
            account: 'fp-user-1',
            siteCount: 2,
        });
    });

    it('sets site_auth without the Secure flag on plain-HTTP local requests outside production', async () => {
        await issueWebSession('user-1', new NextRequest('http://localhost:3000/login'), 'email');

        expect(mocks.cookieSet).toHaveBeenCalledWith('site_auth', expect.any(String), expect.objectContaining({ secure: false }));
    });
});

describe('safeCallbackPath', () => {
    it('keeps same-site absolute paths', () => {
        expect(safeCallbackPath('/account')).toBe('/account');
        expect(safeCallbackPath('/sites/s1?tab=2')).toBe('/sites/s1?tab=2');
    });

    it('rejects protocol-relative and backslash paths', () => {
        expect(safeCallbackPath('//evil.example')).toBeNull();
        expect(safeCallbackPath('/\\evil.example')).toBeNull();
    });

    it('rejects absolute URLs, relative paths and empty values', () => {
        expect(safeCallbackPath('https://evil.example')).toBeNull();
        expect(safeCallbackPath('account')).toBeNull();
        expect(safeCallbackPath('')).toBeNull();
        expect(safeCallbackPath(null)).toBeNull();
        expect(safeCallbackPath(undefined)).toBeNull();
    });
});
