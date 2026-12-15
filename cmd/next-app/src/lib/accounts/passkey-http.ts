import { NextResponse, type NextRequest } from 'next/server';
import { isSecureRequest } from '@/lib/request-security';

/** The cookie carrying the id of the ceremony's challenge between the options and the answer. */
export const CHALLENGE_COOKIE = 'webauthn_challenge';
const CHALLENGE_COOKIE_SECONDS = 5 * 60;

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

export function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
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

/** The request body when it looks like a WebAuthn answer (an object with a string `id`); otherwise null. */
export async function readWebAuthnBody<T extends { id: string }>(request: NextRequest): Promise<T | null> {
    try {
        const body: unknown = await request.json();
        if (typeof body === 'object' && body !== null && 'id' in body && typeof body.id === 'string') return body as T;
    } catch {
        // Not JSON.
    }
    return null;
}
