import { NextResponse } from 'next/server';
import { safeCallbackPath } from '@/lib/web-session';
import { MAX_LOGIN_CALLBACK_LENGTH } from '@/lib/tesla-login-attempt';

/** Binds a carry-over to the browser that started it (login-CSRF defence). Holds the raw nonce. */
export const CARRYOVER_NONCE_COOKIE = 'carryover_nonce';
export const CARRYOVER_NONCE_PATH = '/carry-over';
export const CARRYOVER_NONCE_MAX_AGE_SECONDS = 120;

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
