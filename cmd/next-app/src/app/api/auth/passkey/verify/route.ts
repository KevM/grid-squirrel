import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import { NextRequest, NextResponse } from 'next/server';
import {
    signInChallengeCookie, clearChallengeCookie, json, notFound, passkeyLimitResponse, passkeyFailed, readWebAuthnBody,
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
 * Verifies the assertion against the challenge in the selected sign-in cookie and starts a session.
 * Every failed assertion answers 400 `passkey_failed`; the cause is only in the log.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const cookie = signInChallengeCookie(request);
    const challengeId = request.cookies.get(cookie)?.value;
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
    clearChallengeCookie(response, request, cookie);
    return response;
}

export const POST = observeRoute('/api/auth/passkey/verify', handlePOST);
