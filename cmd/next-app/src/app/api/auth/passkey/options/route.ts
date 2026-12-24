import { NextRequest, NextResponse } from 'next/server';
import { json, notFound, passkeyLimitResponse, setChallengeCookie, signInChallengeCookie } from '@/lib/accounts/passkey-http';
import { prefersPasskey } from '@/lib/accounts/passkey-preference';
import { hasValidSession } from '@/lib/auth-checks';
import { beginAuthentication } from '@/lib/accounts/passkey-service';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { requestIp } from '@/lib/auth-rate-limit';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/passkey/options
 * The options for signing in with a passkey (no allowCredentials, so the browser can autofill).
 * The challenge travels in the HttpOnly cookie for this sign-in mode.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    // A restored tab may have rendered before a different tab finished signing in.
    if (request.headers.get('x-passkey-auto') === '1' && (!prefersPasskey(request.cookies) || await hasValidSession())) {
        return new NextResponse(null, { status: 204, headers: { 'Cache-Control': 'no-store' } });
    }

    const limited = await passkeyLimitResponse('passkey_options_per_ip', requestIp(request));
    if (limited) return limited;

    const { options, challengeId } = await beginAuthentication();
    const response = json(options);
    setChallengeCookie(response, request, challengeId, signInChallengeCookie(request));
    return response;
}

export const POST = observeRoute('/api/auth/passkey/options', handlePOST);
