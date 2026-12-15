import type { NextRequest } from 'next/server';
import { sameSitePath } from './safe-path';
import { isLoginPrefetch, MAX_LOGIN_CALLBACK_LENGTH, productionLoginOrigin } from './tesla-login-attempt';

/** Carry-over pages on the new host. The old host serves the issue page itself so its redirect can finish. */
export const CARRY_OVER_START_PATH = '/carry-over/start';
export const CARRY_OVER_ISSUE_PATH = '/carry-over/issue';
export const CARRY_OVER_FINISH_PATH = '/carry-over/finish';

export type LegacyHostDecision = { kind: 'serve' } | { kind: 'redirect'; location: URL };

/**
 * Parses an app origin from configuration. Same rules as accountEmailOrigin: no
 * credentials, https only in production (http is allowed elsewhere for local dev).
 */
function parseOrigin(raw: string | undefined): string | null {
    const configured = raw?.trim();
    if (!configured) return null;
    const production = process.env.NODE_ENV === 'production';
    try {
        const url = new URL(configured);
        if (url.username || url.password) return null;
        if (url.protocol === 'https:' || (!production && url.protocol === 'http:')) return url.origin;
    } catch {
        // Treat invalid configuration like a missing origin.
    }
    return null;
}

/** The origin this deployment serves from, as configured. Never derived from a request. */
export function canonicalAppOrigin(): string | null {
    return parseOrigin(process.env.NEXT_PUBLIC_APP_URL);
}

/**
 * The origin of the host being moved away from. Null means no move: unset, invalid,
 * or on the same host as the canonical origin (which would otherwise redirect to itself).
 */
export function legacyAppOrigin(): string | null {
    const canonical = canonicalAppOrigin();
    if (!canonical) return null;
    const legacy = parseOrigin(process.env.LEGACY_APP_URL);
    // Compared by host, as isLegacyHostRequest matches requests: a scheme-only difference would loop.
    return legacy && new URL(legacy).host !== new URL(canonical).host ? legacy : null;
}

export function domainMoveActive(): boolean {
    return legacyAppOrigin() !== null;
}

/** True for requests arriving on the legacy host while the domain move is active. */
export function isLegacyHostRequest(request: NextRequest): boolean {
    const legacy = legacyAppOrigin();
    return legacy !== null && request.nextUrl.host === new URL(legacy).host;
}

/** A top-level page load, not an API call, router prefetch or RSC fetch. */
export function isPageNavigation(request: NextRequest): boolean {
    if (request.method !== 'GET' && request.method !== 'HEAD') return false;
    if (isLoginPrefetch(request) || request.headers.has('rsc')) return false;
    const mode = request.headers.get('sec-fetch-mode');
    if (mode !== null) return mode === 'navigate';
    return (request.headers.get('accept') ?? '').includes('text/html');
}

function isServedOnOldHost(pathname: string): boolean {
    return pathname === '/api' || pathname.startsWith('/api/')
        || pathname.startsWith('/.well-known/')
        || pathname === '/auth/tesla-callback'
        || pathname === CARRY_OVER_ISSUE_PATH;
}

/**
 * The same path and query on the canonical origin. Set as parts, never resolved as a relative URL:
 * `//evil.example/x` would otherwise resolve to another host (an open redirect).
 */
function onCanonical(canonical: string, pathname: string, search: string): URL {
    const url = new URL(canonical);
    url.pathname = pathname;
    url.search = search;
    return url;
}

/**
 * How a request to the legacy host is routed while the domain move is active. Redirects use
 * only the configured canonical origin, never the request host.
 */
export function legacyHostDecision(request: NextRequest): LegacyHostDecision {
    const canonical = canonicalAppOrigin();
    if (!canonical || !isLegacyHostRequest(request)) return { kind: 'serve' };

    const { pathname, search } = request.nextUrl;
    if (isServedOnOldHost(pathname)) return { kind: 'serve' };

    const pathAndQuery = `${pathname}${search}`;
    if (pathname === '/login') {
        // While production Tesla consent still runs on the old host, its /login would bounce straight back.
        const loginOrigin = productionLoginOrigin();
        if (loginOrigin && new URL(loginOrigin).host === request.nextUrl.host) return { kind: 'serve' };
        return { kind: 'redirect', location: onCanonical(canonical, pathname, search) };
    }

    if (isPageNavigation(request)) {
        if (!request.cookies.get('site_auth')?.value) {
            return { kind: 'redirect', location: onCanonical(canonical, pathname, search) };
        }
        const next = sameSitePath(pathAndQuery) && pathAndQuery.length <= MAX_LOGIN_CALLBACK_LENGTH
            ? encodeURIComponent(pathAndQuery)
            : '/';
        return { kind: 'redirect', location: new URL(`${CARRY_OVER_START_PATH}?next=${next}`, canonical) };
    }

    return { kind: 'serve' };
}
