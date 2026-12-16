import { type NextRequest, NextResponse } from 'next/server';
import { safeCallbackPath } from '@/lib/web-session';
import { isLoginPrefetch, MAX_LOGIN_CALLBACK_LENGTH } from '@/lib/tesla-login-attempt';
import { errorFields, logEvent } from '@/lib/observability';

/**
 * Binds a carry-over to the browser that started it (login-CSRF defence). Holds the raw nonce.
 * Named per flow (first 8 hex of the nonce hash) so several tabs restored at once do not share, overwrite
 * or clear one another's cookie.
 */
export function carryoverNonceCookieName(nonceHash: string): string {
    return `${CARRYOVER_NONCE_PREFIX}${nonceHash.slice(0, 8)}`;
}
export const CARRYOVER_NONCE_PATH = '/carry-over';
export const CARRYOVER_NONCE_MAX_AGE_SECONDS = 120;
const CARRYOVER_NONCE_PREFIX = 'carryover_nonce_';
/** More pending flows than any real tab restore; past it, start adds no cookie (in-flight ones still finish). */
export const MAX_PENDING_CARRYOVER_NONCES = 5;

/** Names of this browser's pending carry-over nonce cookies. */
export function pendingCarryoverNonceNames(request: NextRequest): string[] {
    return request.cookies.getAll().map(c => c.name).filter(name => name.startsWith(CARRYOVER_NONCE_PREFIX));
}

/** Expires a nonce cookie on the response. */
export function clearCarryoverNonce(response: NextResponse, name: string, secure: boolean): void {
    response.cookies.set(name, '', { httpOnly: true, sameSite: 'lax', secure, path: CARRYOVER_NONCE_PATH, maxAge: 0 });
}

/**
 * Anything but a top-level page load (HEAD, prefetch, or a subresource or fetch, which sends a non-navigate
 * Sec-Fetch-Mode): it must not plant cookies, store codes or claim them. Every real hop is a redirect-followed navigation.
 */
export function isSpeculativeCarryover(request: NextRequest): boolean {
    const mode = request.headers.get('sec-fetch-mode');
    return request.method === 'HEAD' || isLoginPrefetch(request) || (mode !== null && mode !== 'navigate');
}

/** A same-site path no longer than the login callback cap, or `/`. Applied at every hop. */
export function carryoverNext(value: string | null): string {
    const path = safeCallbackPath(value);
    return path !== null && path.length <= MAX_LOGIN_CALLBACK_LENGTH ? path : '/';
}

/** A 307 that is never cached and never leaks the code through a Referer header. */
export function carryoverRedirect(location: URL): NextResponse {
    const response = NextResponse.redirect(location);
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Referrer-Policy', 'no-referrer');
    return response;
}

/** A carry-over step failed unexpectedly (a database error): the person is left signed out, never on an error page. */
export function logCarryoverError(error: unknown): void {
    logEvent('warn', 'accounts.carryover.rejected', { reason: 'error' });
    logEvent('error', 'accounts.carryover.failed', errorFields(error));
}
