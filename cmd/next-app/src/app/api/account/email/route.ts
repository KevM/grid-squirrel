import { NextRequest, NextResponse } from 'next/server';
import { accountEmailOrigin } from '@/lib/accounts/account-email-origin';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { EMAIL_CHANGE_CALLBACK_COOKIE, setEmailCallbackCookie } from '@/lib/accounts/email-callback-cookie';
import { MAX_EMAIL_LENGTH, startEmailChallenge } from '@/lib/accounts/email-sign-in-service';
import { requestIp } from '@/lib/auth-rate-limit';
import { getCurrentUser } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

/**
 * POST /api/account/email  { email, callback? }
 * Emails a confirmation link and code to the address a signed-in account wants as its sign-in email.
 * The challenge is bound to the session's account, so another account cannot finish it. A safe
 * `callback` is saved in a cookie so the emailed link, which carries none, can return to it.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const appUrl = accountEmailOrigin(request);
    if (!appUrl) return json({ error: 'temporarily_unavailable' }, 503);

    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return json({ error: 'invalid_email' }, 400);
    }
    const { email, callback } = (typeof body === 'object' && body !== null ? body : {}) as { email?: unknown; callback?: unknown };
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH + 16) return json({ error: 'invalid_email' }, 400);

    const result = await startEmailChallenge({
        purpose: 'email_change',
        email,
        userId: user.id,
        ip: requestIp(request),
        appUrl,
    });
    switch (result.status) {
        case 'invalid_email': return json({ error: 'invalid_email' }, 400);
        case 'unavailable': return json({ error: 'temporarily_unavailable' }, 503);
        case 'retry_later': return json({ error: 'retry_later', reason: result.reason, retryAfter: result.retryAfter.toISOString() }, 429);
        case 'sent': return setEmailCallbackCookie(json({ challengeId: result.challengeId }), request, EMAIL_CHANGE_CALLBACK_COOKIE, callback);
    }
}

export const POST = observeRoute('/api/account/email', handlePOST);
