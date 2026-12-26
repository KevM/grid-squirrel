import { cache } from 'react';
import { cookies } from 'next/headers';
import { validateSessionAgainstAuthState, verifySiteToken } from './auth-jwt';
import { UserRepo } from './user-repo';
import { SiteRepo, type SiteSummary } from './site-repo';
import { logSessionRejection } from './observability';
import { memoizeInRequestContext } from './request-context';
import { isSessionRevoked } from './session-revocation-repo';

const SITE_AUTH_COOKIE = 'site_auth';
const RESOLVED_AUTH_CONTEXT_KEY = Symbol('pwusage.resolvedAuth');

interface ResolvedAuth {
    userId: string;
    roles: string[];
    siteIds: string[];
    mappedIds: string[];
    /**
     * id + name rows from the same membership read that produced `siteIds`.
     */
    sites: SiteSummary[];
    /** The session_version this session was validated at (DB-checked tokens only). */
    sessionVersion?: number;
    sessionId?: string;
    originalIat?: number;
}

async function resolveAuthUncached(): Promise<ResolvedAuth | null> {
    const cookieStore = await cookies();
    const token = cookieStore.get(SITE_AUTH_COOKIE)?.value;
    if (!token) {
        logSessionRejection('missing-cookie');
        return null;
    }

    const decoded = verifySiteToken(token);
    if (!decoded?.sub) return null;

    const [revoked, authState] = await Promise.all([
        decoded.sid ? isSessionRevoked(decoded.sid) : Promise.resolve(false),
        new UserRepo().getAuthState(decoded.sub),
    ]);
    if (revoked) {
        logSessionRejection('revoked-session', decoded.sub);
        return null;
    }

    const rejection = validateSessionAgainstAuthState(
        { sub: decoded.sub, sv: decoded.sv, orig_iat: decoded.orig_iat },
        authState
    );
    if (rejection) {
        logSessionRejection(rejection, decoded.sub);
        return null;
    }
    if (!authState) return null;

    const sites = await new SiteRepo().getSiteSummariesForUser(decoded.sub);
    return {
        userId: decoded.sub,
        roles: authState.roles,
        siteIds: sites.map(s => s.id),
        mappedIds: sites.filter(s => !s.readOnly).map(s => s.id),
        sites: sites.map(({ id, name }) => ({ id, name })),
        sessionVersion: decoded.sv ?? 0,
        sessionId: decoded.sid,
        originalIat: decoded.orig_iat,
    };
}

/**
 * Resolves the request's auth state from the DB (source of truth) after
 * verifying the site_auth JWT. The JWT is only a cache: active status,
 * session_version, roles, and site memberships always come from the DB so
 * revoked sessions and stale claims take effect immediately, not at token
 * expiry. Legacy tokens without `sv` are treated as session_version 0.
 * Tokens without `sub` (pre-PR-#86) cannot be DB-checked and keep the
 * historical token-claims behavior.
 *
 * Uses both `React.cache` (for Server Component renders) and `RequestContext`
 * (for Route Handlers, where `React.cache` does not memoize across calls).
 */
const resolveAuth = cache(async (): Promise<ResolvedAuth | null> =>
    memoizeInRequestContext(RESOLVED_AUTH_CONTEXT_KEY, resolveAuthUncached)
);

/** The signed-in user's roles from the DB-checked auth state; [] when signed out. */
export const getCurrentRoles = cache(async (): Promise<string[]> => {
    const auth = await resolveAuth();
    return auth ? auth.roles : [];
});

export const isUserAdmin = cache(async (): Promise<boolean> => {
    const auth = await resolveAuth();
    return !!auth && auth.roles.includes('admin');
});

/**
 * True when the request carries a site_auth session that passes the DB checks
 * (active user, current session_version). Unlike getAuthorizedSiteIds(), this
 * distinguishes a revoked session from a valid car-only session with no sites.
 */
export const hasValidSession = cache(async (): Promise<boolean> => {
    return !!(await resolveAuth());
});

export const getCurrentUser = cache(async (): Promise<{ id: string, email?: string } | null> => {
    const auth = await resolveAuth();
    if (!auth || !auth.userId) return null;
    return { id: auth.userId };
});

/**
 * The signed-in user plus the session_version their session was validated at.
 * For actions that must not outlive the session that approved them (OAuth
 * consent): bind the result to this version, not to whatever the database
 * holds when the write lands, so a concurrent "Sign out everywhere" wins.
 */
export const getCurrentSession = cache(async (): Promise<{ id: string; sessionVersion: number } | null> => {
    const auth = await resolveAuth();
    if (!auth?.userId || auth.sessionVersion === undefined) return null;
    return { id: auth.userId, sessionVersion: auth.sessionVersion };
});

/** A provider reconnect continues the exact session that authorized it. */
export async function getContinuingSession() {
    const auth = await resolveAuth();
    if (!auth?.userId || auth.sessionVersion === undefined || !auth.sessionId || auth.originalIat === undefined) return null;
    return { userId: auth.userId, sessionVersion: auth.sessionVersion, sessionId: auth.sessionId, originalIat: auth.originalIat };
}

// Only reviewed read paths opt in. Mutations and integration grants keep
// their existing mapping requirement, including callers on older clients.
export const verifySiteAccess = cache(async (siteId: string, access?: 'read'): Promise<boolean> => {
    const auth = await resolveAuth();
    if (!auth) return false;
    return (access === 'read' ? auth.siteIds : auth.mappedIds).includes(siteId);
});

export const getAuthorizedSiteIds = cache(async (): Promise<string[]> => {
    const auth = await resolveAuth();
    return auth ? auth.mappedIds : [];
});

// Reuse the current membership read from resolveAuth.
export const getAuthorizedSites = cache(async (access?: 'read'): Promise<SiteSummary[]> => {
    const auth = await resolveAuth();
    if (!auth) return [];
    return access === 'read' ? auth.sites : auth.sites.filter(site => auth.mappedIds.includes(site.id));
});

export async function getDefaultSiteId(): Promise<string | null> {
    const siteIds = (await resolveAuth())?.siteIds ?? [];
    return siteIds.length > 0 ? siteIds[0] : null;
}
