import { NextRequest, NextResponse } from 'next/server';
import { json, notFound, passkeyLimitResponse, setChallengeCookie } from '@/lib/accounts/passkey-http';
import { beginRegistration } from '@/lib/accounts/passkey-service';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { getCurrentUser } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/account/passkeys/registration-options
 * The options for adding a passkey; the body is the options object itself. The challenge's id
 * travels in the `webauthn_challenge` cookie.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);
    const limited = await passkeyLimitResponse('passkey_registration_per_account', user.id);
    if (limited) return limited;

    const result = await beginRegistration(user.id);
    if (result.status === 'passkey_limit') return json({ error: 'passkey_limit' }, 409);
    if (result.status === 'no_confirmed_email') return json({ error: 'no_confirmed_email' }, 400);

    const response = json(result.options);
    setChallengeCookie(response, request, result.challengeId);
    return response;
}

export const POST = observeRoute('/api/account/passkeys/registration-options', handlePOST);
