import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import { NextRequest, NextResponse } from 'next/server';
import {
    CHALLENGE_COOKIE, clearChallengeCookie, json, notFound, passkeyLimitResponse, passkeyFailed, readWebAuthnBody,
} from '@/lib/accounts/passkey-http';
import { finishRegistration } from '@/lib/accounts/passkey-service';
import { rememberPasskey } from '@/lib/accounts/passkey-preference';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { getCurrentSession } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/account/passkeys/registration  (the browser's RegistrationResponseJSON)
 * Verifies the new credential against the challenge in the `webauthn_challenge` cookie and stores it.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const session = await getCurrentSession();
    if (!session) return json({ error: 'unauthorized' }, 401);
    const limited = await passkeyLimitResponse('passkey_registration_per_account', session.id);
    if (limited) return limited;

    const body = await readWebAuthnBody<RegistrationResponseJSON>(request);
    if (!body) return passkeyFailed();

    const result = await finishRegistration({
        userId: session.id,
        sessionVersion: session.sessionVersion,
        challengeId: request.cookies.get(CHALLENGE_COOKIE)?.value ?? '',
        response: body,
    });
    if (result.status === 'passkey_limit') return json({ error: 'passkey_limit' }, 409);
    if (result.status === 'no_confirmed_email') return json({ error: 'no_confirmed_email' }, 400);
    const response = result.status === 'ok' ? json(result.passkey) : passkeyFailed();
    if (result.status === 'ok') rememberPasskey(response, request);
    clearChallengeCookie(response, request);
    return response;
}

export const POST = observeRoute('/api/account/passkeys/registration', handlePOST);
