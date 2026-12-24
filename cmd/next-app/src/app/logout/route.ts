import { PASSKEY_PREFERRED } from '@/lib/accounts/passkey-preference';
import { NextRequest, NextResponse } from 'next/server';
import { CONNECT_NOTICE_COOKIE } from '@/lib/accounts/connect-notice-cookie';
import { verifySiteToken } from '@/lib/auth-jwt';
import { revokeSession } from '@/lib/session-revocation-repo';
import { isCrossOriginRequest, isSecureRequest } from '@/lib/request-security';
import { safeCallbackPath } from '@/lib/web-session';
import { MAX_LOGIN_CALLBACK_LENGTH } from '@/lib/tesla-login-attempt';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/**
 * POST /logout — ends this browser's (or the native app's) session.
 *
 * Signing out is a state change, so it takes an intentional POST: the web
 * header's form, or the iOS app's URLSession request (which may omit Origin;
 * `isCrossOriginRequest` allows that). A cross-origin POST is refused before
 * the cookie is touched. The 303 makes the browser follow with GET /, where a
 * 307 would re-POST to the home page.
 */
export async function POST(request: NextRequest): Promise<NextResponse> {
    // no-referrer on sign-in and account pages can redact a form POST's Origin.
    // Only trust that opaque origin for a browser-confirmed same-origin navigation.
    const sameOriginForm = request.headers.get('origin') === 'null'
        && request.headers.get('sec-fetch-site') === 'same-origin'
        && request.headers.get('sec-fetch-mode') === 'navigate';
    if (!sameOriginForm && isCrossOriginRequest(request)) {
        return NextResponse.json({ error: 'Cross-origin requests are not allowed' }, { status: 403, headers: NO_STORE });
    }

    const token = request.cookies.get('site_auth')?.value;
    const decoded = token ? verifySiteToken(token) : null;
    if (decoded?.sid && decoded.orig_iat !== undefined) {
        try {
            await revokeSession(decoded.sid, decoded.orig_iat);
        } catch {
            return NextResponse.json({ error: 'Could not sign out' }, { status: 503, headers: NO_STORE });
        }
    }

    const destination = await requestedNextPath(request) ?? '/';
    const response = NextResponse.redirect(new URL(destination, request.nextUrl), { status: 303, headers: NO_STORE });
    response.cookies.delete(PASSKEY_PREFERRED);
    response.cookies.set('site_auth', '', {
        httpOnly: true,
        secure: isSecureRequest(request),
        maxAge: 0,
        path: '/',
        sameSite: 'lax',
    });
    response.cookies.delete(CONNECT_NOTICE_COOKIE);
    return response;
}

/**
 * An optional form field `next` names where to go after sign-out (the no-sites
 * OAuth branch sends the account to sign in again). Anything unsafe, oversized or
 * absent falls back to `/`; a body that is not a form (the iOS app sends none) is
 * simply no `next`.
 */
async function requestedNextPath(request: NextRequest): Promise<string | null> {
    let next: FormDataEntryValue | null;
    try {
        next = (await request.formData()).get('next');
    } catch {
        return null;
    }
    if (typeof next !== 'string' || next.length > MAX_LOGIN_CALLBACK_LENGTH) return null;
    return safeCallbackPath(next);
}

/**
 * GET never signs out: a link, prefetch, image or cross-site navigation must
 * not be able to end someone's session.
 */
export async function GET(): Promise<NextResponse> {
    return NextResponse.json({ error: 'Use POST to sign out' }, {
        status: 405,
        headers: { ...NO_STORE, Allow: 'POST' },
    });
}
