import { NextRequest, NextResponse } from 'next/server';
import { json, notFound, setChallengeCookie } from '@/lib/accounts/passkey-http';
import { beginAuthentication } from '@/lib/accounts/passkey-service';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/passkey/options
 * The options for signing in with a passkey (no allowCredentials, so the browser can autofill).
 * The challenge's id travels in the `webauthn_challenge` cookie.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const { options, challengeId } = await beginAuthentication();
    const response = json(options);
    setChallengeCookie(response, request, challengeId);
    return response;
}

export const POST = observeRoute('/api/auth/passkey/options', handlePOST);
