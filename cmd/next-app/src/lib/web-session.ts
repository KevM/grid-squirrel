import { cookies } from 'next/headers';
import { COOKIE_MAX_AGE_SECONDS, signSiteToken } from './auth-jwt';
import { isSecureRequest } from './request-security';
import { sameSitePath } from './safe-path';
import { SiteRepo } from './site-repo';
import { UserRepo } from './user-repo';
import { CONNECT_NOTICE_COOKIE } from './accounts/connect-notice-cookie';
import { accountFingerprint, logEvent } from './observability';

/** How the person proved who they are. Only used for the issuance log today. */
export type SessionMethod = 'tesla' | 'email' | 'passkey';

/**
 * The one place that issues the `site_auth` cookie. It never refuses an account
 * for having zero sites: email and passkey accounts can have none. Callers decide
 * their own redirect rules (the Tesla callback still sends zero-site users to /no-sites).
 */
export async function issueWebSession(
    userId: string,
    request: Request,
    method: SessionMethod,
    claims?: { siteIds: string[]; roles: string[] },
): Promise<void> {
    // `claims` is what this sign-in just resolved (the Tesla callback passes its result).
    // Without it, sites and roles are read from the DB.
    const [sites, authState] = await Promise.all([
        claims ? null : new SiteRepo().getSitesForUser(userId),
        new UserRepo().getAuthState(userId),
    ]);
    const siteIds = claims ? claims.siteIds : (sites ?? []).map(site => site.id);
    const roles = claims ? claims.roles : (authState?.roles ?? []);
    // Stamp the current session_version so a fresh sign-in after a sign-out-everywhere
    // bump is not immediately treated as revoked.
    const token = signSiteToken(siteIds, roles, userId, undefined, authState?.sessionVersion ?? 0);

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
}

/**
 * A post-sign-in redirect target that stays on this site. Protocol-relative
 * (`//host`) and backslash (`/\host`) forms are rejected because browsers treat
 * them as off-site URLs.
 */
export function safeCallbackPath(value: string | null | undefined): string | null {
    return sameSitePath(value);
}
