import { NextResponse, type NextRequest } from 'next/server';
import { checkAuthRateLimit, type AuthLimit } from '@/lib/auth-rate-limit';
import { isSecureRequest } from '@/lib/request-security';

/** The cookie carrying the id of the ceremony's challenge between the options and the answer. */
export const CHALLENGE_COOKIE = 'webauthn_challenge';
const CHALLENGE_COOKIE_SECONDS = 5 * 60;

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

export async function passkeyLimitResponse(limit: Extract<AuthLimit, `passkey_${string}`>, subject: string): Promise<NextResponse | null> {
    const result = await checkAuthRateLimit(limit, subject);
    if (result.allowed) return null;
    if (result.reason === 'unavailable') return json({ error: 'temporarily_unavailable' }, 503);
    return json({ error: 'retry_later', retryAfter: new Date(Date.now() + result.retryAfterSeconds * 1000).toISOString() }, 429);
}

export function notFound(): NextResponse {
    return new NextResponse(null, { status: 404 });
}

/** The one answer for every sign-in or registration failure, so a caller cannot tell the causes apart. */
export function passkeyFailed(): NextResponse {
    return json({ error: 'passkey_failed' }, 400);
}

export function setChallengeCookie(response: NextResponse, request: NextRequest, challengeId: string): void {
    response.cookies.set(CHALLENGE_COOKIE, challengeId, {
        httpOnly: true, secure: isSecureRequest(request), maxAge: CHALLENGE_COOKIE_SECONDS, path: '/', sameSite: 'lax',
    });
}

export function clearChallengeCookie(response: NextResponse, request: NextRequest): void {
    response.cookies.set(CHALLENGE_COOKIE, '', {
        httpOnly: true, secure: isSecureRequest(request), maxAge: 0, path: '/', sameSite: 'lax',
    });
}

// Allow room for the base64url encoding of a 1023-byte WebAuthn credential ID.
const MAX_CREDENTIAL_ID_LENGTH = 1500;

export async function readWebAuthnBody<T extends { id: string }>(request: NextRequest): Promise<T | null> {
    try {
        const body: unknown = await request.json();
        if (typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'string'
            && body.id.length > 0 && body.id.length <= MAX_CREDENTIAL_ID_LENGTH) return body as T;
    } catch {
        // Not JSON.
    }
    return null;
}
