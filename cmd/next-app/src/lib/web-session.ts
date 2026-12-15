import { cookies } from 'next/headers';
import { COOKIE_MAX_AGE_SECONDS, MAX_SESSION_SECONDS, signSiteToken } from './auth-jwt';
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
/** Sets the site_auth cookie; false only when a continued session has ended (nothing is set). */
export async function issueWebSession(
    userId: string,
    request: Request,
    method: SessionMethod,
    claims?: { siteIds: string[]; roles: string[] },
    options: { continuingSessionVersion?: number; sessionId?: string; originalIat?: number } = {},
): Promise<boolean> {
    // `claims` is what this sign-in just resolved (the Tesla callback passes its result).
    // Without it, sites and roles are read from the DB.
    const [sites, authState] = await Promise.all([
        claims ? null : new SiteRepo().getSitesForUser(userId),
        new UserRepo().getAuthState(userId),
    ]);
    const siteIds = claims ? claims.siteIds : (sites ?? []).map(site => site.id);
    const roles = claims ? claims.roles : (authState?.roles ?? []);
    // A fresh sign-in stamps the current session_version, so it is not treated as revoked after a
    // sign-out-everywhere bump. Continuing an existing session (a Tesla reconnect by the signed-in
    // account) must never upgrade it: if the version moved on, that session was revoked and nothing
    // is issued; otherwise the token keeps that version, so a bump right after this read still ends it.
    const currentVersion = authState?.sessionVersion ?? 0;
    const { continuingSessionVersion, sessionId, originalIat } = options;
    if (continuingSessionVersion !== undefined && continuingSessionVersion !== currentVersion) return false;
    // A carried-over session must still be live: same checks every request makes, so the log never
    // records a session that the next request would reject.
    if (sessionId !== undefined && (!authState?.isActive || await isSessionRevoked(sessionId))) return false;
    if (originalIat !== undefined && originalIat + MAX_SESSION_SECONDS <= Math.floor(Date.now() / 1000)) return false;
    const token = signSiteToken(siteIds, roles, userId, originalIat, continuingSessionVersion ?? currentVersion, sessionId);

    const cookieStore = await cookies();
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

/**
 * A post-sign-in redirect target that stays on this site. Protocol-relative
 * (`//host`) and backslash (`/\host`) forms are rejected because browsers treat
 * them as off-site URLs.
 */
export function safeCallbackPath(value: string | null | undefined): string | null {
    return sameSitePath(value);
}
