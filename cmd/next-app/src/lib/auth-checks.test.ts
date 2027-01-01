import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    cookies: vi.fn(),
    verifySiteToken: vi.fn(),
    getAuthState: vi.fn(),
    getSiteSummariesForUser: vi.fn(),
    getSiteSummariesByIds: vi.fn(),
    logSessionRejection: vi.fn(),
}));
vi.mock('./observability', () => ({ logSessionRejection: mocks.logSessionRejection }));

vi.mock('next/headers', () => ({
    cookies: mocks.cookies
}));

vi.mock('./auth-jwt', async importOriginal => ({
    ...await importOriginal<typeof import('./auth-jwt')>(),
    verifySiteToken: mocks.verifySiteToken
}));

vi.mock('./user-repo', () => ({
    isUserActive: vi.fn(),
    UserRepo: class {
        getAuthState = mocks.getAuthState;
    }
}));

vi.mock('./site-repo', () => ({
    SiteRepo: class {
        getSiteSummariesForUser = mocks.getSiteSummariesForUser;
        getSiteSummariesByIds = mocks.getSiteSummariesByIds;
    }
}));

import { withRequestContext } from './request-context';
import { getContinuingSession, getCurrentSession, getCurrentUser, verifySiteAccess, getAuthorizedSiteIds, getAuthorizedSites, isUserAdmin, hasValidSession } from './auth-checks';

describe('getAuthorizedSites', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.cookies.mockResolvedValue({
            get: vi.fn((name: string) => name === 'site_auth' ? { value: 'test-jwt-token' } : undefined)
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
    });

    it('returns the id and name rows from the membership read auth already made', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['stale'], roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'a', name: 'Cabin' }, { id: 'b', name: 'Home' }]);

        expect(await getAuthorizedSites()).toEqual([{ id: 'a', name: 'Cabin' }, { id: 'b', name: 'Home' }]);
        expect(await getAuthorizedSiteIds()).toEqual(['a', 'b']);
        expect(mocks.getSiteSummariesForUser).toHaveBeenCalledWith('user-1');
        expect(mocks.getSiteSummariesByIds).not.toHaveBeenCalled();
    });

    it('allows unmapped reads without admitting writes or integration grants', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'invited', sites: ['other'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'home', name: 'Home', readOnly: true }]);
        expect(await verifySiteAccess('home', 'read')).toBe(true);
        expect(await verifySiteAccess('other', 'read')).toBe(false);
        expect(await verifySiteAccess('home')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
        expect(await getAuthorizedSites('read')).toEqual([{ id: 'home', name: 'Home' }]);
        expect(await getAuthorizedSites()).toEqual([]);
    });

    it('keeps platform administration separate from home membership', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'operator' });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['admin'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'mine' }]);
        expect(await isUserAdmin()).toBe(true);
        expect(await verifySiteAccess('mine')).toBe(true);
        expect(await verifySiteAccess('other')).toBe(false);
    });

    it('denies subjectless admin and site claims', async () => {
        mocks.verifySiteToken.mockReturnValue({ sites: ['a'], roles: ['admin'] });
        expect(await getAuthorizedSites()).toEqual([]);
        expect(await isUserAdmin()).toBe(false);
        expect(await verifySiteAccess('a')).toBe(false);
        expect(await getCurrentSession()).toBeNull();
        expect(mocks.getAuthState).not.toHaveBeenCalled();
    });

    it('reads nothing for a revoked session', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['a'], roles: ['user'], sv: 0 });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 3, roles: ['user'] });

        expect(await getAuthorizedSites()).toEqual([]);
        expect(mocks.getSiteSummariesForUser).not.toHaveBeenCalled();
        expect(mocks.getSiteSummariesByIds).not.toHaveBeenCalled();
    });

    it('reads nothing for a legacy token with no claimed sites', async () => {
        mocks.verifySiteToken.mockReturnValue({ sites: [], roles: ['user'] });
        expect(await getAuthorizedSites()).toEqual([]);
        expect(mocks.getSiteSummariesByIds).not.toHaveBeenCalled();
    });
});

describe('auth-checks.ts', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.cookies.mockResolvedValue({
            get: vi.fn((name: string) => name === 'site_auth' ? { value: 'test-jwt-token' } : undefined)
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'site-1' }]);
    });

    it('returns null/false/empty array when site_auth cookie is missing or malformed', async () => {
        mocks.cookies.mockResolvedValue({
            get: vi.fn().mockReturnValue(undefined)
        });
        mocks.verifySiteToken.mockReturnValue(null);

        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
        expect(await isUserAdmin()).toBe(false);
        expect(mocks.logSessionRejection).toHaveBeenCalledWith('missing-cookie');
    });

    it('rejects a token issued before the account was (re)created, but not one from its creation second', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'], createdAtSeconds: 1000.7 });

        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['site-1'], roles: ['user'], sv: 0, orig_iat: 900 });
        expect(await getCurrentUser()).toBeNull();
        expect(mocks.logSessionRejection).toHaveBeenCalledWith('revoked-session', 'user-1');
    });

    it('passes verified session identity to mobile connect only when complete and live', async () => {
        const token = { sub: 'user-1', sites: [], roles: ['user'], sv: 4, orig_iat: 900 };
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.verifySiteToken.mockReturnValue(token);
        expect(await getContinuingSession()).toBeNull();
        const revoked = vi.spyOn(await import('./session-revocation-repo'), 'isSessionRevoked').mockResolvedValue(false);
        try {
            mocks.verifySiteToken.mockReturnValue({ ...token, sid: 'sid' });
            expect(await getContinuingSession()).toEqual({ userId: 'user-1', sessionVersion: 4, sessionId: 'sid', originalIat: 900 });
            revoked.mockResolvedValue(true);
            expect(await getContinuingSession()).toBeNull();
        } finally {
            revoked.mockRestore();
        }
    });

    it('getCurrentSession returns the session_version the session was validated at', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 4, roles: ['user'] });
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['site-1'], roles: ['user'], sv: 4 });
        expect(await getCurrentSession()).toEqual({ id: 'user-1', sessionVersion: 4 });
    });

    it('getCurrentSession is null for a revoked session and for a legacy token with no subject', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 5, roles: ['user'] });
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['site-1'], roles: ['user'], sv: 4 });
        expect(await getCurrentSession()).toBeNull();
    });

    it('accepts a token minted in the same second the account was created', async () => {
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'], createdAtSeconds: 1000.7 });
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['site-1'], roles: ['user'], sv: 0, orig_iat: 1000 });
        expect(await getCurrentUser()).toMatchObject({ id: 'user-1' });
    });

    it('returns null/false/empty array without throwing when verifySiteToken returns invalid/malformed payload', async () => {
        mocks.verifySiteToken.mockReturnValue(null);

        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
        expect(await isUserAdmin()).toBe(false);
    });

    it('blocks getCurrentUser, verifySiteAccess, and getAuthorizedSiteIds when user is inactive/revoked', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'revoked-user-123',
            sites: ['site-1'],
            roles: ['admin']
        });
        mocks.getAuthState.mockResolvedValue({ isActive: false, sessionVersion: 0, roles: ['admin'] });

        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
        expect(mocks.logSessionRejection).toHaveBeenCalledWith('inactive-account', 'revoked-user-123');
    });

    it('blocks getCurrentUser when the user row no longer exists', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'deleted-user',
            sites: ['site-1'],
            roles: ['user']
        });
        mocks.getAuthState.mockResolvedValue(null);

        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
    });

    it('grants access for active user with DB-derived sites', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'active-user-123',
            sites: ['stale-site'],
            roles: ['user']
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'site-1' }]);

        const user = await getCurrentUser();
        expect(user).toEqual({ id: 'active-user-123' });
        expect(await verifySiteAccess('site-1')).toBe(true);
        expect(await getAuthorizedSiteIds()).toEqual(['site-1']);
        expect(await isUserAdmin()).toBe(false);
    });

    // Closing the stale-claims gap: site membership must come from the DB,
    // not the JWT's sites claim, which can outlive an unassignment.
    it('ignores stale site claims in the JWT and authorizes from DB membership', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'active-user-123',
            sites: ['unassigned-site'],
            roles: ['user']
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'current-site' }]);

        expect(await verifySiteAccess('unassigned-site')).toBe(false);
        expect(await verifySiteAccess('current-site')).toBe(true);
        expect(await getAuthorizedSiteIds()).toEqual(['current-site']);
    });

    // Stale role claims: admin must be re-derived from the DB too.
    it('ignores stale admin role in the JWT and reads roles from the DB', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'demoted-user',
            sites: ['site-1'],
            roles: ['admin']
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'site-1' }]);

        expect(await isUserAdmin()).toBe(false);
        expect(await verifySiteAccess('other-site')).toBe(false);
        expect(await verifySiteAccess('site-1')).toBe(true);
    });

    it('denies site access to admin role if user is inactive/revoked', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'inactive-admin',
            sites: ['site-1'],
            roles: ['admin']
        });
        mocks.getAuthState.mockResolvedValue({ isActive: false, sessionVersion: 0, roles: ['admin'] });

        expect(await verifySiteAccess('site-1')).toBe(false);
    });

    // Sign-out-everywhere: a token whose sv trails the DB session_version is revoked.
    it('blocks a session whose token sv trails the DB session_version', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'revoked-session-user',
            sites: ['site-1'],
            roles: ['admin'],
            sv: 0
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 1, roles: ['admin'] });

        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
        expect(await getAuthorizedSiteIds()).toEqual([]);
        expect(await isUserAdmin()).toBe(false);
    });

    it('allows a session whose token sv matches the DB session_version', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'current-session-user',
            sites: ['site-1'],
            roles: ['user'],
            sv: 2
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 2, roles: ['user'] });

        expect(await getCurrentUser()).toEqual({ id: 'current-session-user' });
        expect(await verifySiteAccess('site-1')).toBe(true);
    });

    // Legacy tokens without `sv` are treated as version 0: valid while the DB
    // version is still 0, revoked once it has been bumped.
    it('treats a legacy token without sv as version 0 and blocks it after a version bump', async () => {
        mocks.verifySiteToken.mockReturnValue({
            sub: 'legacy-user',
            sites: ['site-1'],
            roles: ['user']
        });

        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        expect(await getCurrentUser()).toEqual({ id: 'legacy-user' });

        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 1, roles: ['user'] });
        expect(await getCurrentUser()).toBeNull();
        expect(await verifySiteAccess('site-1')).toBe(false);
    });

    it('hasValidSession is false for a revoked session and true for a current one', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['site-1'], roles: ['user'], sv: 0 });

        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 1, roles: ['user'] });
        expect(await hasValidSession()).toBe(false);

        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        expect(await hasValidSession()).toBe(true);
    });

    it('hasValidSession is true for a car-only user with no sites', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'car-user', sites: [], roles: ['user'], sv: 0 });
        mocks.getSiteSummariesForUser.mockResolvedValue([]);

        expect(await hasValidSession()).toBe(true);
        expect(await getAuthorizedSiteIds()).toEqual([]);
    });
});

describe('auth resolution inside a route request', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.cookies.mockResolvedValue({
            get: vi.fn((name: string) => name === 'site_auth' ? { value: 'test-jwt-token' } : undefined)
        });
        mocks.getAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: ['user'] });
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sites: ['a'], roles: ['user'] });
        mocks.getSiteSummariesForUser.mockResolvedValue([{ id: 'a', name: 'Home' }]);
    });

    it('rejects a revoked session for both concurrent checks before reading memberships', async () => {
        mocks.verifySiteToken.mockReturnValue({ sub: 'user-1', sid: 'revoked', sites: ['a'] });
        const revoked = vi.spyOn(await import('./session-revocation-repo'), 'isSessionRevoked').mockResolvedValue(true);
        try {
            await withRequestContext(async () => {
                expect(await Promise.all([getCurrentUser(), verifySiteAccess('a', 'read')])).toEqual([null, false]);
            });
            expect(revoked).toHaveBeenCalledExactlyOnceWith('revoked');
            expect(mocks.getSiteSummariesForUser).not.toHaveBeenCalled();
        } finally {
            revoked.mockRestore();
        }
    });

    it('resolves identity while membership is pending and still checks read-only access', async () => {
        let release!: () => void;
        const waiting = new Promise<void>(resolve => { release = resolve; });
        mocks.getSiteSummariesForUser.mockImplementationOnce(async () => {
            await waiting;
            return [{ id: 'home', name: 'Home', readOnly: true }];
        });
        await withRequestContext(async () => {
            const access = verifySiteAccess('home', 'read');
            const identity = vi.fn();
            const current = getCurrentUser().then(identity);
            try {
                await vi.waitFor(() => expect(identity).toHaveBeenCalledWith({ id: 'user-1' }));
                expect(mocks.getSiteSummariesForUser).toHaveBeenCalledTimes(1);
            } finally {
                release();
                await current;
            }
            expect(await access).toBe(true);
            expect(await verifySiteAccess('home')).toBe(false);
            expect(await verifySiteAccess('a', 'read')).toBe(false);
        });
        expect(mocks.getAuthState).toHaveBeenCalledTimes(1);
        expect(mocks.getSiteSummariesForUser).toHaveBeenCalledTimes(1);
    });

    it('reads auth state once per request even where React.cache does not memoize', async () => {
        await withRequestContext(async () => {
            expect(await getCurrentUser()).toMatchObject({ id: 'user-1' });
            expect(await verifySiteAccess('a')).toBe(true);
        });
        expect(mocks.getAuthState).toHaveBeenCalledTimes(1);
        expect(mocks.getSiteSummariesForUser).toHaveBeenCalledTimes(1);
    });
});
