import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { NextRequest, NextResponse } from 'next/server';
import {
    CHALLENGE_COOKIE, clearChallengeCookie, json, notFound, passkeyLimitResponse, passkeyFailed, readWebAuthnBody,
} from '@/lib/accounts/passkey-http';
import { finishAuthentication } from '@/lib/accounts/passkey-service';
import { rememberPasskey } from '@/lib/accounts/passkey-preference';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { requestIp } from '@/lib/auth-rate-limit';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/passkey/verify  (the browser's AuthenticationResponseJSON)
 * Verifies the assertion against the challenge in the `webauthn_challenge` cookie and starts a session.
 * Every failed assertion answers 400 `passkey_failed`; the cause is only in the log.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const challengeId = request.cookies.get(CHALLENGE_COOKIE)?.value;
    if (!challengeId) return passkeyFailed();
    const limited = await passkeyLimitResponse('passkey_verify_per_ip', requestIp(request));
    if (limited) return limited;

    const body = await readWebAuthnBody<AuthenticationResponseJSON>(request);
    if (!body) return passkeyFailed();

    const result = await finishAuthentication({
        challengeId,
        response: body,
        request,
    });
    const response = result.status === 'ok' ? json({ next: '/account' }) : passkeyFailed();
    if (result.status === 'ok') rememberPasskey(response, request);
    clearChallengeCookie(response, request);
    return response;
}

export const POST = observeRoute('/api/auth/passkey/verify', handlePOST);
