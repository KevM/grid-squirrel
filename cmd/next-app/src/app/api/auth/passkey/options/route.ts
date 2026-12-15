import { NextRequest, NextResponse } from 'next/server';
import { json, notFound, setChallengeCookie } from '@/lib/accounts/passkey-http';
import { beginAuthentication } from '@/lib/accounts/passkey-service';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { checkAuthRateLimit, requestIp } from '@/lib/auth-rate-limit';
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

    const limit = await checkAuthRateLimit('passkey_options_per_ip', requestIp(request));
    if (!limit.allowed) {
        if (limit.reason === 'unavailable') return json({ error: 'temporarily_unavailable' }, 503);
        return json({ error: 'retry_later', retryAfter: new Date(Date.now() + limit.retryAfterSeconds * 1000).toISOString() }, 429);
    }

    const { options, challengeId } = await beginAuthentication();
    const response = json(options);
    setChallengeCookie(response, request, challengeId);
    return response;
}

export const POST = observeRoute('/api/auth/passkey/options', handlePOST);
