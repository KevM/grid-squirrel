import crypto from 'crypto';
import type { NextRequest } from 'next/server';
import { consentTeslaApp, parseTeslaAppId, type TeslaAppId } from './tesla-apps';

export const LOGIN_ATTEMPT_SECONDS = 10 * 60;
export const MAX_LOGIN_ATTEMPTS = 8;
// `m.` marks a native app attempt, so a callback that has lost the attempt cookie
// can still end the app's sign-in sheet. It is a routing hint only: nothing
// trusts it for success, which still needs the cookie's PKCE metadata.
const ATTEMPT_STATE = /^v2\.(?:m\.)?([a-f0-9]{32})$/;
const MOBILE_ATTEMPT_STATE = /^v2\.m\.[a-f0-9]{32}$/;
const COOKIE_PREFIX = 'auth_attempt_';
/**
 * The canonical origin each Tesla app's login runs on in production. Tesla redirects
 * back to the origin the consent app registered, so this is fixed per app and is not
 * read from NEXT_PUBLIC_APP_URL: a misconfigured public URL must not move production sign-in.
 */
export const TESLA_LOGIN_ORIGINS: Record<TeslaAppId, string> = {
    'tesla:pwusage': 'https://pwusage.fm.rodeo',
    'tesla:gridsquirrel': 'https://gridsquirrel.app',
};

export interface TeslaLoginAttempt {
    nonce: string;
    loginId: string;
    expiresAt: number;
    callback?: string;
    mobileAttemptId?: string;
    mobileChallenge?: string;
    mobileState?: string;
    archiveNotice?: boolean;
    /** The Tesla app this consent was sent through; absent on attempts that predate multi-app support. */
    teslaApp?: TeslaAppId;
    /**
     * Accounts switch on: the signed-in web account that started this attempt to connect Tesla. The
     * callback connects only if that same account is still signed in; absent means not a connect.
     */
    connectUserId?: string;
    /**
     * A native attempt's raw connect ticket. The cookie is not signed, so it carries no account: the
     * callback claims the ticket and takes the account and session version from the database.
     */
    connectTicket?: string;
}

export function newLoginAttemptState(mobile: boolean): string {
    return `v2.${mobile ? 'm.' : ''}${crypto.randomBytes(16).toString('hex')}`;
}

export function isMobileAttemptState(state: string): boolean {
    return MOBILE_ATTEMPT_STATE.test(state);
}

export function loginAttemptCookieName(state: string): string | undefined {
    const match = ATTEMPT_STATE.exec(state);
    return match ? `${COOKIE_PREFIX}${match[1]}` : undefined;
}

export function isAttemptCookie(name: string): boolean {
    return /^auth_attempt_[a-f0-9]{32}$/.test(name);
}

export function readLoginAttempt(value: string | undefined): TeslaLoginAttempt | undefined {
    if (!value) return undefined;
    try {
        const parsed: unknown = JSON.parse(value);
        if (!parsed || typeof parsed !== 'object') return undefined;
        const attempt = parsed as Record<string, unknown>;
        if (typeof attempt.loginId !== 'string' || !/^[a-f0-9-]{36}$/.test(attempt.loginId)
            || typeof attempt.nonce !== 'string' || !/^[a-f0-9]{32}$/.test(attempt.nonce)
            || typeof attempt.expiresAt !== 'number' || !Number.isFinite(attempt.expiresAt)
            || attempt.expiresAt <= Date.now()
            || attempt.expiresAt > Date.now() + LOGIN_ATTEMPT_SECONDS * 1000) return undefined;
        for (const key of ['callback', 'mobileAttemptId', 'mobileChallenge', 'mobileState', 'connectUserId', 'connectTicket']) {
            if (attempt[key] !== undefined && typeof attempt[key] !== 'string') return undefined;
        }
        if (attempt.archiveNotice !== undefined && typeof attempt.archiveNotice !== 'boolean') return undefined;
        // Absent means an attempt from before multi-app support; anything else must be a known app.
        const teslaApp = parseTeslaAppId(attempt.teslaApp);
        if (attempt.teslaApp !== undefined && !teslaApp) return undefined;
        return { ...(attempt as unknown as TeslaLoginAttempt), teslaApp };
    } catch {
        return undefined;
    }
}

/** The longest return path a sign-in keeps (an `/oauth/authorize` URL with long client parameters fits). */
export const MAX_LOGIN_CALLBACK_LENGTH = 3072;

export function safeLoginCallback(callback: string | null): string | undefined {
    return callback && callback.length <= MAX_LOGIN_CALLBACK_LENGTH && callback.startsWith('/')
        && !callback.startsWith('//') && !/[\\\x00-\x20\x7f]/.test(callback) ? callback : undefined;
}

/**
 * Origin for the configured consent app. Unknown config yields undefined rather than a
 * throw, because the login routes run this before their own misconfiguration response.
 */
function consentLoginOrigin(): string | undefined {
    try {
        return TESLA_LOGIN_ORIGINS[consentTeslaApp()];
    } catch {
        return undefined;
    }
}

/** The origin production Tesla sign-in must run on, or undefined outside production (or on unknown config). */
export function productionLoginOrigin(): string | undefined {
    return process.env.VERCEL_ENV === 'production' ? consentLoginOrigin() : undefined;
}

/** Do not create cookies on an alias and then send the callback to the canonical host. */
export function productionLoginRedirect(request: NextRequest): URL | undefined {
    const origin = productionLoginOrigin();
    if (!origin || request.nextUrl.origin === origin) return undefined;
    return new URL(request.nextUrl.pathname + request.nextUrl.search, origin);
}

export function isLoginPrefetch(request: NextRequest): boolean {
    return request.headers.has('next-router-prefetch')
        || /prefetch/i.test(request.headers.get('purpose') ?? '')
        || /prefetch/i.test(request.headers.get('sec-purpose') ?? '');
}

/** Production auth never depends on an accidentally changed public URL setting. */
export function teslaLoginBaseUrl(configuredUrl: string): string {
    return process.env.VERCEL_ENV === 'production' ? TESLA_LOGIN_ORIGINS[consentTeslaApp()] : configuredUrl;
}
