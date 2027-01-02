import { configuredOrigin } from './app-origin';
import type { NextRequest } from 'next/server';
import { sameSitePath } from './safe-path';
import { isLoginPrefetch, MAX_LOGIN_CALLBACK_LENGTH, productionLoginOrigin } from './tesla-login-attempt';

/** Carry-over pages on the new host. The old host serves the issue page itself so its redirect can finish. */
export const CARRY_OVER_START_PATH = '/carry-over/start';
export const CARRY_OVER_ISSUE_PATH = '/carry-over/issue';
export const CARRY_OVER_FINISH_PATH = '/carry-over/finish';

export type LegacyHostDecision = { kind: 'serve' } | { kind: 'redirect'; location: URL };

/** The origin this deployment serves from, as configured. Never derived from a request. */
export function canonicalAppOrigin(): string | null {
    return configuredOrigin(process.env.NEXT_PUBLIC_APP_URL);
}

/** Resolve both destinations together. A scheme-only change would redirect to the same host. */
function moveOrigins() {
    const canonical = canonicalAppOrigin();
    const legacy = configuredOrigin(process.env.LEGACY_APP_URL);
    if (!canonical || !legacy) return null;
    const legacyHost = new URL(legacy).host;
    return legacyHost === new URL(canonical).host ? null : { canonical, legacy, legacyHost };
}

export function domainMoveForRequest(request: NextRequest) {
    const move = moveOrigins();
    return move && { ...move, onLegacyHost: request.nextUrl.host === move.legacyHost };
}

export function legacyAppOrigin(): string | null {
    return moveOrigins()?.legacy ?? null;
}

export function domainMoveActive(): boolean {
    return moveOrigins() !== null;
}

export function isLegacyHostRequest(request: NextRequest): boolean {
    return domainMoveForRequest(request)?.onLegacyHost ?? false;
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
    const move = domainMoveForRequest(request);
    if (!move?.onLegacyHost) return { kind: 'serve' };
    const { canonical } = move;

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
