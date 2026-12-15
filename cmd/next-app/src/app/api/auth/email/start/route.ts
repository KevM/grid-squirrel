import { NextRequest, NextResponse } from 'next/server';
import { accountEmailOrigin } from '@/lib/accounts/account-email-origin';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { setEmailCallbackCookie, SIGN_IN_CALLBACK_COOKIE } from '@/lib/accounts/email-callback-cookie';
import { MAX_EMAIL_LENGTH, startEmailChallenge } from '@/lib/accounts/email-sign-in-service';
import { requestIp } from '@/lib/auth-rate-limit';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * POST /api/auth/email/start  { email, callback? }
 * Emails a sign-in link and code. The answer is the same for every address that can be tried, so it
 * never says whether an account exists; only quota and rate limits show.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const appUrl = accountEmailOrigin(request);
    if (!appUrl) return json({ error: 'temporarily_unavailable' }, 503);

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return json({ error: 'invalid_email' }, 400);
    }
    const { email, callback } = (typeof body === 'object' && body !== null ? body : {}) as { email?: unknown; callback?: unknown };
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH + 16) return json({ error: 'invalid_email' }, 400);

    const result = await startEmailChallenge({
        purpose: 'sign_in',
        email,
        ip: requestIp(request),
        appUrl,
    });
    switch (result.status) {
        case 'invalid_email': return json({ error: 'invalid_email' }, 400);
        case 'unavailable': return json({ error: 'temporarily_unavailable' }, 503);
        case 'retry_later': return json({ error: 'retry_later', reason: result.reason, retryAfter: result.retryAfter.toISOString() }, 429);
    }

    return setEmailCallbackCookie(json({ challengeId: result.challengeId }), request, SIGN_IN_CALLBACK_COOKIE, callback);
}

export const POST = observeRoute('/api/auth/email/start', handlePOST);
