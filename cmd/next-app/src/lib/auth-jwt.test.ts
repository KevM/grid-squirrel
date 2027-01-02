import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { checkRefreshNeeded, signSiteToken, verifySiteToken } from './auth-jwt';

const { rejectionLog } = vi.hoisted(() => ({ rejectionLog: vi.fn() }));
vi.mock('./session-revocation-repo', () => ({ isSessionRevoked: vi.fn().mockResolvedValue(false) }));
vi.mock('./observability', () => ({ logSessionRejection: rejectionLog }));

const mockGetAuthState = vi.fn();
const mockGetSitesForUser = vi.fn();

// Mock user-repo and site-repo so the refresh path's claim re-derivation and revocation checks
// are controllable and never touch the real pg pool / database.
vi.mock('./user-repo', () => {
    return {
        getAuthState(id: string) {
            return mockGetAuthState(id);
        },
        isUserActive: vi.fn(),
    };
});

vi.mock('./site-repo', () => {
    return {
        SiteRepo: class {
            getSitesForUser(id: string) {
                return mockGetSitesForUser(id);
            }
        },
    };
});

// In tests NODE_ENV !== 'production', so auth-jwt falls back to this default
// secret (see getAuthSecret in auth-jwt.ts). We sign fixtures with the same
// value so checkRefreshNeeded can verify them.
const TEST_SECRET = process.env.AUTH_SECRET!;
const DAY = 24 * 60 * 60;

it('distinguishes expired sessions from invalid signatures without logging their values', () => {
    rejectionLog.mockClear();
    const expired = jwt.sign({ sites: ['s1'] }, TEST_SECRET, { expiresIn: -1 });
    expect(verifySiteToken(expired)).toBeNull();
    expect(rejectionLog).toHaveBeenLastCalledWith('expired-session');
    expect(verifySiteToken('malformed')).toBeNull();
    expect(rejectionLog).toHaveBeenLastCalledWith('invalid-session');
});

function nowSeconds() {
    return Math.floor(Date.now() / 1000);
}

describe('verifySiteToken', () => {
    beforeEach(() => {
        mockGetAuthState.mockResolvedValue({ isActive: true, roles: [] });
        mockGetSitesForUser.mockResolvedValue([]);
    });

    it('rejects subjectless sessions at verification and refresh', async () => {
        const legacy = jwt.sign({ sites: ['s1'], roles: ['admin'] }, TEST_SECRET, { expiresIn: 60 });
        expect(verifySiteToken(legacy) === null).toBe(true);
        expect(await checkRefreshNeeded(legacy) === null).toBe(true);
    });

    it('rejects a still-unexpired token at the absolute session boundary', () => {
        const token = jwt.sign({ sites: ['s1'], sub: 'u1', orig_iat: nowSeconds() - 90 * DAY }, TEST_SECRET, { expiresIn: 60 });
        expect(verifySiteToken(token)).toBeNull();
    });

    it('uses the original issued-at time for legacy tokens', async () => {
        const origin = nowSeconds() - 89 * DAY - 60;
        const token = jwt.sign({ sites: ['s1'], sub: 'u1', iat: origin, exp: nowSeconds() + 60 }, TEST_SECRET);
        expect(verifySiteToken(token)?.orig_iat).toBe(origin);
        const refreshed = await checkRefreshNeeded(token);
        expect(refreshed).toBeTruthy();
        expect((jwt.decode(refreshed!) as jwt.JwtPayload).exp).toBe(origin + 90 * DAY);
    });

    it('keeps the absolute expiry when the clock ticks during signing', () => {
        const now = 1_800_000_000;
        const origin = now - 90 * DAY + 60;
        const clock = vi.spyOn(Date, 'now').mockReturnValueOnce(now * 1000).mockReturnValue((now + 1) * 1000);
        try {
            const token = signSiteToken(['s1'], [], 'u1', origin);
            expect(jwt.decode(token)).toMatchObject({ iat: now, exp: origin + 90 * DAY });
        } finally {
            clock.mockRestore();
        }
    });

    it('caps a refreshed token to the remaining absolute lifetime', async () => {
        const origin = nowSeconds() - 90 * DAY + 60;
        const token = jwt.sign({ sites: ['s1'], sub: 'u1', orig_iat: origin }, TEST_SECRET, { expiresIn: 30 });
        const refreshed = await checkRefreshNeeded(token);
        expect(refreshed).toBeTruthy();
        expect((jwt.decode(refreshed!) as jwt.JwtPayload).exp).toBe(origin + 90 * DAY);
    });
    it('rejects a session older than 90 days and accepts one 89 days old', () => {
        const tooOld = jwt.sign({ sites: ['s1'], sub: 'u1', orig_iat: nowSeconds() - 90 * DAY - 60 }, TEST_SECRET, { expiresIn: 60 });
        const justInside = jwt.sign({ sites: ['s1'], sub: 'u1', orig_iat: nowSeconds() - 89 * DAY }, TEST_SECRET, { expiresIn: 60 });
        expect(verifySiteToken(tooOld)).toBeNull();
        expect(verifySiteToken(justInside)).toMatchObject({ sites: ['s1'] });
    });

    it('accepts the HS256 tokens signSiteToken issues', () => {
        const token = signSiteToken(['s1'], ['user'], 'u1');
        expect(verifySiteToken(token)).toMatchObject({ sites: ['s1'], roles: ['user'], sub: 'u1' });
    });

    it('embeds and verifies the session_version (sv) claim', () => {
        const token = signSiteToken(['s1'], ['user'], 'u1', undefined, 3);
        expect(verifySiteToken(token)).toMatchObject({ sites: ['s1'], roles: ['user'], sub: 'u1', sv: 3 });
    });

    it('defaults sv to 0 when signing without an explicit session version', () => {
        const token = signSiteToken(['s1'], ['user'], 'u1');
        expect(verifySiteToken(token)?.sv).toBe(0);
    });

    it('verifies a legacy token without an sv claim and reports sv as undefined', () => {
        const legacy = jwt.sign({ sites: ['s1'], roles: ['user'], sub: 'u1', orig_iat: nowSeconds() }, TEST_SECRET, {
            expiresIn: 60,
        });
        const decoded = verifySiteToken(legacy);
        expect(decoded).toMatchObject({ sites: ['s1'], roles: ['user'], sub: 'u1' });
        expect(decoded?.sv).toBeUndefined();
    });

    // Pinning the accepted algorithm keeps a future key-type change from reopening
    // algorithm confusion. These tokens are only ever minted as HS256.
    it('rejects a token signed with a different HMAC algorithm', () => {
        const token = jwt.sign({ sites: ['s1'], roles: ['user'], sub: 'u1' }, TEST_SECRET, {
            algorithm: 'HS384',
            expiresIn: 60,
        });
        expect(verifySiteToken(token)).toBeNull();
    });
});

describe('checkRefreshNeeded', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 0 });
        mockGetSitesForUser.mockResolvedValue([{ id: 's1' }]);
    });

    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('refreshes a token that is within the 24h refresh window for an active user', async () => {
        const expiringSoon = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 } // 60s remaining < 24h threshold
        );

        const refreshed = await checkRefreshNeeded(expiringSoon);

        expect(refreshed).toBeTruthy();
        expect(refreshed).not.toBe(expiringSoon);
        const claims = verifySiteToken(refreshed!);
        expect(claims?.sub).toBe('u1');
        expect(claims?.sites).toEqual(['s1']);
        expect(claims?.roles).toEqual(['user']);
    });

    it('re-derives roles and sites from DB when refreshing token (fixes stale claims vulnerability)', async () => {
        // Token claims indicate admin role and access to s1 and s2
        const expiringSoon = jwt.sign(
            { sites: ['s1', 's2'], roles: ['admin'], sub: 'u1', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        // DB state shows user was demoted to 'user' role and s2 was unassigned
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 0 });
        mockGetSitesForUser.mockResolvedValue([{ id: 's1' }]);

        const refreshed = await checkRefreshNeeded(expiringSoon);

        expect(refreshed).toBeTruthy();
        const claims = verifySiteToken(refreshed!);
        expect(claims?.sub).toBe('u1');
        expect(claims?.roles).toEqual(['user']); // Admin role demoted
        expect(claims?.sites).toEqual(['s1']);   // Stale site s2 removed
    });

    it('stamps the DB session_version into the refreshed token', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 2 });
        mockGetSitesForUser.mockResolvedValue([{ id: 's1' }]);

        const expiringSoon = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', sv: 2, orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        const refreshed = await checkRefreshNeeded(expiringSoon);

        expect(refreshed).toBeTruthy();
        expect(verifySiteToken(refreshed!)?.sv).toBe(2);
    });

    // A token whose sv is behind the DB session_version was revoked by
    // sign-out-everywhere. Refresh must NOT re-stamp the new sv — that would
    // auto-un-revoke a stolen/old session on its next refresh window.
    it('refuses to refresh a session revoked by a session_version bump', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 1 });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const revokedToken = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', sv: 0, orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        expect(await checkRefreshNeeded(revokedToken)).toBeNull();
        expect(warn.mock.calls.length).toBe(0);
        expect(rejectionLog.mock.lastCall?.[0]).toBe('revoked-session');
    });

    it('treats a legacy token without sv as version 0 and refuses refresh once the DB version is bumped', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 1 });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const legacyToken = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        expect(await checkRefreshNeeded(legacyToken)).toBeNull();
        expect(warn.mock.calls.length).toBe(0);
        expect(rejectionLog.mock.lastCall?.[0]).toBe('revoked-session');
    });

    it('gracefully migrates a legacy token (no sv) to the current DB version when it is still 0', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'u1', isActive: true, roles: ['user'], sessionVersion: 0 });
        mockGetSitesForUser.mockResolvedValue([{ id: 's1' }]);

        const legacyToken = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        const refreshed = await checkRefreshNeeded(legacyToken);

        expect(refreshed).toBeTruthy();
        expect(verifySiteToken(refreshed!)?.sv).toBe(0);
    });

    it('does not refresh a freshly issued token (outside the window)', async () => {
        const fresh = signSiteToken(['s1'], ['user'], 'u1'); // 7-day expiry
        expect(await checkRefreshNeeded(fresh)).toBeNull();
    });

    it('refuses to refresh once the absolute session cap is exceeded', async () => {
        const stale = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'u1', orig_iat: nowSeconds() - 91 * DAY },
            TEST_SECRET,
            { expiresIn: 60 } // would otherwise be inside the refresh window
        );
        expect(await checkRefreshNeeded(stale)).toBeNull();
    });

    // Security regression guard (Codex P1): a revoked/inactive user must not have
    // their session extended, otherwise JWT-only authz paths that don't recheck
    // user status keep honoring the cookie until the 90-day absolute cap.
    it('refuses to refresh and records rejection when the user has been revoked/deactivated', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'revoked-user', isActive: false, roles: ['user'] });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const expiringSoon = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'revoked-user', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        expect(await checkRefreshNeeded(expiringSoon)).toBeNull();
        expect(mockGetAuthState).toHaveBeenCalledWith('revoked-user');
        expect(warn.mock.calls.length).toBe(0);
        expect(rejectionLog.mock.lastCall?.[0]).toBe('inactive-account');
    });

    // Parity with accountOps.isActive(), which requires is_active === true: a NULL
    // is_active (column is nullable BOOLEAN DEFAULT TRUE) must be treated as
    // inactive here too, not silently promoted to active.
    it('rejects a session that predates a recreated account before reading sites', async () => {
        const now = Math.floor(Date.now() / 1000);
        const token = jwt.sign({ sub: 'recreated', sites: [], iat: now - DAY, orig_iat: now - DAY }, TEST_SECRET, { expiresIn: DAY + 60 });
        mockGetAuthState.mockResolvedValue({ isActive: true, sessionVersion: 0, roles: [], createdAtSeconds: now });
        mockGetSitesForUser.mockClear();
        expect(await checkRefreshNeeded(token)).toBeNull();
        expect(rejectionLog).toHaveBeenCalledWith('revoked-session', 'recreated');
        expect(mockGetSitesForUser).not.toHaveBeenCalled();
    });

    it('refuses to refresh when is_active is NULL', async () => {
        mockGetAuthState.mockResolvedValue({ id: 'null-active-user', isActive: null, roles: ['user'] });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const expiringSoon = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'null-active-user', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        expect(await checkRefreshNeeded(expiringSoon)).toBeNull();
        expect(mockGetAuthState).toHaveBeenCalledWith('null-active-user');
        expect(warn.mock.calls.length).toBe(0);
        expect(rejectionLog.mock.lastCall?.[0]).toBe('inactive-account');
    });

    it('refuses to refresh and records rejection when the user is not found in DB', async () => {
        mockGetAuthState.mockResolvedValue(null);
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

        const expiringSoon = jwt.sign(
            { sites: ['s1'], roles: ['user'], sub: 'deleted-user', orig_iat: nowSeconds() },
            TEST_SECRET,
            { expiresIn: 60 }
        );

        expect(await checkRefreshNeeded(expiringSoon)).toBeNull();
        expect(mockGetAuthState).toHaveBeenCalledWith('deleted-user');
        expect(warn.mock.calls.length).toBe(0);
        expect(rejectionLog.mock.lastCall?.[0]).toBe('missing-account');
    });

    // Instrumentation: the catch must surface verification failures instead of
    // swallowing them silently (that silence hid the original refresh regression).
    it('returns null and logs a warning on a malformed token', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(await checkRefreshNeeded('not.a.valid.jwt')).toBeNull();
        expect(warn).toHaveBeenCalled();
    });
});
