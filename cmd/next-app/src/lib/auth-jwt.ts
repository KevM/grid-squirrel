import jwt from 'jsonwebtoken';
import { createHash, randomUUID } from 'node:crypto';
import { logSessionRejection } from './observability';
import { getAuthSecret } from './auth-secret';
export { getAuthSecret };

// Configurable via Env (defaults: 7 days expiry, refresh if < 24h remaining)
const EXPIRY_DAYS = parseInt(process.env.JWT_EXPIRY_DAYS || '7', 10);
const REFRESH_HOURS = parseInt(process.env.JWT_REFRESH_THRESHOLD_HOURS || '24', 10);
const MAX_SESSION_DAYS = 90; // Absolute limit even with sliding refresh

export const COOKIE_MAX_AGE_SECONDS = EXPIRY_DAYS * 24 * 60 * 60;
const REFRESH_THRESHOLD_SECONDS = REFRESH_HOURS * 60 * 60;
export const MAX_SESSION_SECONDS = MAX_SESSION_DAYS * 24 * 60 * 60;

// signSiteToken always issues HS256. Pinning it here means a future change to
// AUTH_SECRET (for example an asymmetric key) cannot silently make verification
// accept a token signed with an unexpected algorithm.
const SITE_TOKEN_ALGORITHM = 'HS256';

export interface SiteAuthClaims {
    sites: string[];
    sid?: string;
    roles?: string[]; // Added roles
    sub?: string;     // User ID (Standard JWT Subject claim)
    sv?: number;      // session_version from User row; absent = legacy token (treated as 0)
    orig_iat?: number; // Original issued at (for absolute session cap)
    iat?: number;
    exp?: number;
}

/**
 * True when a token was issued before this account row was created. A deleted account that
 * signs in again gets a fresh row (session_version back at 0), so pre-deletion tokens must
 * not authenticate it. Whole-second floor: a token minted in the creation second stays valid.
 */
export function tokenPredatesAccount(origIat: number | undefined, createdAtSeconds: number | null | undefined): boolean {
    if (origIat === undefined || createdAtSeconds == null) return false;
    return origIat < Math.floor(createdAtSeconds);
}

export type SessionAuthRejectionReason = 'missing-account' | 'inactive-account' | 'revoked-session';

/**
 * Shared DB-backed session validity check for both auth-checks and SiteService.
 * Rejects missing, inactive, session_version-revoked, and pre-recreation tokens.
 */
export function validateSessionAgainstAuthState(
    decoded: { sub: string; sv?: number; orig_iat?: number },
    authState: { isActive: boolean; sessionVersion: number; createdAtSeconds?: number | null } | null
): SessionAuthRejectionReason | null {
    if (!authState) return 'missing-account';
    if (!authState.isActive) return 'inactive-account';
    if ((decoded.sv ?? 0) < authState.sessionVersion) return 'revoked-session';
    if (tokenPredatesAccount(decoded.orig_iat, authState.createdAtSeconds)) return 'revoked-session';
    return null;
}

export function signSiteToken(siteIds: string[], roles: string[], userId: string, originalIat?: number, sessionVersion: number = 0, sessionId: string = randomUUID()): string {
    const now = Math.floor(Date.now() / 1000);
    const origin = originalIat ?? now;
    const lifetime = Math.min(COOKIE_MAX_AGE_SECONDS, origin + MAX_SESSION_SECONDS - now);
    if (lifetime <= 0) throw new Error('Cannot sign an expired session');
    const payload: SiteAuthClaims = {
        sites: siteIds,
        sid: sessionId,
        roles,
        sv: sessionVersion,
        orig_iat: origin
    };
    if (!userId.trim()) throw new Error('Missing session subject');
    payload.sub = userId;

    return jwt.sign(payload, getAuthSecret(), {
        expiresIn: lifetime
    });
}

function sessionOrigin(decoded: SiteAuthClaims): number | null {
    const origin = decoded.orig_iat ?? decoded.iat;
    const now = Math.floor(Date.now() / 1000);
    return typeof origin === 'number' && Number.isFinite(origin) && origin <= now &&
        now < origin + MAX_SESSION_SECONDS ? origin : null;
}

function sessionId(decoded: SiteAuthClaims, token: string): string {
    return decoded.sid ?? createHash('sha256').update(token).digest('hex');
}

export function verifySiteToken(token: string): { sites: string[], roles: string[], sub?: string, sv?: number, orig_iat?: number, sid?: string } | null {
    try {
        const decoded = jwt.verify(token, getAuthSecret(), { algorithms: [SITE_TOKEN_ALGORITHM] }) as SiteAuthClaims;
        const origin = sessionOrigin(decoded);
        if (origin === null) {
            logSessionRejection('expired-session');
            return null;
        }
        if (typeof decoded.sub === 'string' && decoded.sub.trim() && Array.isArray(decoded.sites)) {
            return {
                sites: decoded.sites,
                sid: sessionId(decoded, token),
                roles: decoded.roles || [],
                sub: decoded.sub,
                sv: decoded.sv,
                orig_iat: origin
            };
        }
        logSessionRejection('invalid-session');
        return null;
    } catch (error) {
        logSessionRejection(error instanceof jwt.TokenExpiredError ? 'expired-session' : 'invalid-session');
        return null;
    }
}

/**
 * Checks if the token needs refreshing (is nearing expiration).
 * Returns the new token if refreshed, or null if not needed/invalid.
 */
export async function checkRefreshNeeded(token: string): Promise<string | null> {
    try {
        const decoded = jwt.verify(token, getAuthSecret(), { algorithms: [SITE_TOKEN_ALGORITHM] }) as SiteAuthClaims;
        if (typeof decoded?.sub !== 'string' || !decoded.sub.trim() || !decoded.exp || !Array.isArray(decoded.sites)) return null;
        const origin = sessionOrigin(decoded);
        if (origin === null) return null;

        const now = Math.floor(Date.now() / 1000);
        const timeRemaining = decoded.exp - now;

        if (timeRemaining < REFRESH_THRESHOLD_SECONDS) {
            const { isSessionRevoked } = await import('./session-revocation-repo');
            const sid = sessionId(decoded, token);
            if (await isSessionRevoked(sid)) return null;
            const { UserRepo } = await import('./user-repo');
            const { SiteRepo } = await import('./site-repo');

            const userRepo = new UserRepo();
            const user = await userRepo.getById(decoded.sub);

            // Match UserRepo.isActive() semantics (is_active === true): the
            // column is a nullable BOOLEAN, so treat NULL/undefined as
            // inactive too.
            if (!user || user.is_active !== true) {
                logSessionRejection(user ? 'inactive-account' : 'missing-account', decoded.sub);
                return null;
            }

            // Refuse to refresh a session revoked by sign-out-everywhere (or any
            // session_version bump). Legacy tokens without `sv` are treated as 0,
            // so they refresh (and migrate to the current sv) only while the DB
            // version is still 0. Once the version is bumped, old tokens are
            // blocked here permanently — re-stamping the new sv here would
            // auto-un-revoke a stolen/revoked session on its next refresh window.
            const dbSessionVersion = user.session_version ?? 0;
            const tokenSessionVersion = decoded.sv ?? 0;
            if (tokenSessionVersion < dbSessionVersion) {
                logSessionRejection('revoked-session', decoded.sub);
                return null;
            }

            const createdAt = user.created_at ? new Date(user.created_at).getTime() / 1000 : null;
            if (tokenPredatesAccount(origin, createdAt)) {
                logSessionRejection('revoked-session', decoded.sub);
                return null;
            }

            const userSites = await new SiteRepo().getSitesForUser(decoded.sub);
            return signSiteToken(userSites.map(s => s.id), user.roles || [], decoded.sub, origin, dbSessionVersion, sid);
        }

        return null;
    } catch (err) {
        // Verification failed (expired/tampered/malformed). Surface it: a silent
        // catch here previously hid a broken refresh path for weeks. Logging the
        // error name lets us distinguish "cookie present but rejected" (e.g.
        // TokenExpiredError) from "cookie absent" when diagnosing reauth issues.
        console.warn(`[AuthJWT] checkRefreshNeeded could not verify token: ${(err as Error)?.name ?? 'unknown error'}`);
        return null;
    }
}
