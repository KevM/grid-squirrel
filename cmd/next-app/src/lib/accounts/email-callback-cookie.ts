import type { NextRequest, NextResponse } from 'next/server';
import { isSecureRequest } from '@/lib/request-security';
import { MAX_LOGIN_CALLBACK_LENGTH } from '@/lib/tesla-login-attempt';
import { safeCallbackPath } from '@/lib/web-session';

/** Where an email sign-in returns after the emailed link is opened (the link carries no callback). */
export const SIGN_IN_CALLBACK_COOKIE = 'email_callback';
/** Where an email change (e.g. the email-unconfirmed gate) returns after the emailed link is opened. */
export const EMAIL_CHANGE_CALLBACK_COOKIE = 'email_change_callback';

type CallbackCookie = typeof SIGN_IN_CALLBACK_COOKIE | typeof EMAIL_CHANGE_CALLBACK_COOKIE;

const CALLBACK_COOKIE_SECONDS = 15 * 60;

function cookieOptions(request: NextRequest, maxAge: number) {
    return { httpOnly: true, secure: isSecureRequest(request), maxAge, path: '/', sameSite: 'lax' } as const;
}

/** Saves a safe same-site callback (up to the length /login accepts) for 15 minutes; anything else clears a saved one. */
export function setEmailCallbackCookie(response: NextResponse, request: NextRequest, name: CallbackCookie, callback: unknown): NextResponse {
    const path = typeof callback === 'string' && callback.length <= MAX_LOGIN_CALLBACK_LENGTH ? safeCallbackPath(callback) : null;
    if (!path) return clearEmailCallbackCookie(response, request, name);
    response.cookies.set(name, path, cookieOptions(request, CALLBACK_COOKIE_SECONDS));
    return response;
}

export function clearEmailCallbackCookie(response: NextResponse, request: NextRequest, name: CallbackCookie): NextResponse {
    response.cookies.set(name, '', cookieOptions(request, 0));
    return response;
}

/** The saved callback, if it is still a safe same-site path. */
export function savedEmailCallback(request: NextRequest, name: CallbackCookie): string | null {
    return safeCallbackPath(request.cookies.get(name)?.value);
}
