import { sessionDeadline } from './session-lifetime';
import { cookies } from 'next/headers';
import { COOKIE_MAX_AGE_SECONDS, signSiteToken, verifySiteToken } from './auth-jwt';
import { isSecureRequest } from './request-security';
import { sameSitePath } from './safe-path';
import { isSessionRevoked } from './session-revocation-repo';
import { SiteRepo } from './site-repo';
import { UserRepo } from './user-repo';
import { CONNECT_NOTICE_COOKIE } from './accounts/connect-notice-cookie';
import { accountFingerprint, logEvent } from './observability';

/** How the person proved who they are. Only used for the issuance log today. */
export type SessionMethod = 'tesla' | 'email' | 'passkey' | 'carry-over';

/**
 * The one place that issues the `site_auth` cookie. It never refuses an account
 * for having zero sites: email and passkey accounts can have none. Callers decide
 * their own redirect rules (the Tesla callback still sends zero-site users to /no-sites).
 */
/** Sets the site_auth cookie; false when access ended during sign-in or continuation (nothing is set). */
export async function issueWebSession(
    userId: string,
    request: Request,
    method: SessionMethod,
    claims?: { siteIds: string[]; roles: string[] },
    options: { continuingSessionVersion?: number; sessionId?: string; originalIat?: number } = {},
): Promise<boolean> {
    let signInVersion: number | undefined;
    // Tesla callbacks already reconcile. Carry-over continues an existing session.
    if (process.env.VERCEL_ENV === 'preview' && (method === 'email' || method === 'passkey')) {
        const initial = await new UserRepo().getAuthState(userId);
        if (!initial?.isActive) return false;
        signInVersion = initial.sessionVersion;
        const { reconcilePreviewSignIn } = await import('./site-membership-daily');
        await reconcilePreviewSignIn(userId);
    }
    // `claims` is what this sign-in just resolved (the Tesla callback passes its result).
    // Without it, sites and roles are read from the DB.
    const [sites, authState] = await Promise.all([
        claims ? null : new SiteRepo().getSitesForUser(userId),
        new UserRepo().getAuthState(userId),
    ]);
    if (signInVersion !== undefined && (!authState?.isActive || authState.sessionVersion !== signInVersion)) return false;
    const siteIds = claims ? claims.siteIds : (sites ?? []).map(site => site.id);
    const roles = claims ? claims.roles : (authState?.roles ?? []);
    // A fresh sign-in stamps the current session_version, so it is not treated as revoked after a
    // sign-out-everywhere bump. Continuing an existing session (a Tesla reconnect by the signed-in
    // account) must never upgrade it: if the version moved on, that session was revoked and nothing
    // is issued; otherwise the token keeps that version, so a bump right after this read still ends it.
    const currentVersion = authState?.sessionVersion ?? 0;
    const { continuingSessionVersion } = options;
    if (continuingSessionVersion !== undefined && continuingSessionVersion !== currentVersion) return false;
    const cookieStore = await cookies();
    // Continuing keeps the current cookie's sid and sign-in time (a Tesla reconnect would otherwise fork the
    // session, and signing out on one host would leave a carried-over twin alive on the other).
    const current = continuingSessionVersion !== undefined && options.sessionId === undefined
        ? currentSessionIdentity(cookieStore.get('site_auth')?.value, userId)
        : undefined;
    const sessionId = options.sessionId ?? current?.sessionId;
    const originalIat = options.originalIat ?? current?.originalIat;
    // A carried-over or continued session must still be live: same checks every request makes, so the log
    // never records a session that the next request would reject.
    if (continuingSessionVersion !== undefined && !authState?.isActive) return false;
    if (sessionId !== undefined && await isSessionRevoked(sessionId)) return false;
    if (originalIat !== undefined && sessionDeadline(originalIat) <= Math.floor(Date.now() / 1000)) return false;
    const token = signSiteToken(siteIds, roles, userId, originalIat, continuingSessionVersion ?? currentVersion, sessionId);

    cookieStore.set('site_auth', token, {
        httpOnly: true,
        secure: isSecureRequest(request),
        maxAge: COOKIE_MAX_AGE_SECONDS,
        path: '/',
        sameSite: 'lax',
    });
    // Every new session starts clean of an earlier connect refusal (and its masked address).
    cookieStore.delete(CONNECT_NOTICE_COOKIE);
    logEvent('info', 'auth.session.issued', {
        method,
        account: accountFingerprint(userId),
        siteCount: siteIds.length,
    });
    return true;
}

/** The sid and sign-in time of this account's current cookie, if it carries both. */
function currentSessionIdentity(token: string | undefined, userId: string): { sessionId: string; originalIat: number } | undefined {
    const decoded = token ? verifySiteToken(token) : null;
    if (!decoded || decoded.sub !== userId || decoded.sid === undefined || decoded.orig_iat === undefined) return undefined;
    return { sessionId: decoded.sid, originalIat: decoded.orig_iat };
}

/**
 * A post-sign-in redirect target that stays on this site. Protocol-relative
 * (`//host`) and backslash (`/\host`) forms are rejected because browsers treat
 * them as off-site URLs.
 */
export function safeCallbackPath(value: string | null | undefined): string | null {
    return sameSitePath(value);
}
