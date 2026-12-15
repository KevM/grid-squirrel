import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { NextRequest, NextResponse } from 'next/server';
import {
    CHALLENGE_COOKIE, clearChallengeCookie, json, notFound, passkeyFailed, readWebAuthnBody,
} from '@/lib/accounts/passkey-http';
import { finishAuthentication } from '@/lib/accounts/passkey-service';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/passkey/verify  (the browser's AuthenticationResponseJSON)
 * Verifies the assertion against the challenge in the `webauthn_challenge` cookie and starts a session.
 * Every failure answers 400 `passkey_failed`; the cause is only in the log.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const body = await readWebAuthnBody<AuthenticationResponseJSON>(request);
    if (!body) return passkeyFailed();

    const result = await finishAuthentication({
        challengeId: request.cookies.get(CHALLENGE_COOKIE)?.value ?? '',
        response: body,
        request,
    });
    const response = result.status === 'ok' ? json({ next: '/account' }) : passkeyFailed();
    clearChallengeCookie(response, request);
    return response;
}

export const POST = observeRoute('/api/auth/passkey/verify', handlePOST);
