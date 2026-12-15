import { NextRequest, NextResponse } from 'next/server';
import { confirmEmailForAccount } from '@/lib/accounts/account-for-email';
import { accountEmailOrigin } from '@/lib/accounts/account-email-origin';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { clearEmailCallbackCookie, EMAIL_CHANGE_CALLBACK_COOKIE, savedEmailCallback } from '@/lib/accounts/email-callback-cookie';
import { consumeEmailChallenge } from '@/lib/accounts/email-challenge-repo';
import { parseChallengeProof } from '@/lib/accounts/parse-challenge-proof';
import { buildEmailChangedNotice } from '@/lib/accounts/sign-in-email';
import { getCurrentSession } from '@/lib/auth-checks';
import { checkAuthRateLimit, requestIp } from '@/lib/auth-rate-limit';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { sendEmail } from '@/lib/email/send-email';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

/** Best effort: the change is already made, so a failed notice is logged and not reported. */
async function notifyPreviousAddress(previousEmail: string, appUrl: string): Promise<void> {
    try {
        const result = await sendEmail({ to: previousEmail, ...buildEmailChangedNotice({ appUrl }), category: 'email_change' });
        if (result.status === 'failed' || result.status === 'quota_exceeded') {
            logEvent('warn', 'auth.email.change-notice-failed', { outcome: result.status });
        }
    } catch {
        logEvent('warn', 'auth.email.change-notice-failed', { outcome: 'error' });
    }
}

/**
 * POST /api/account/email/verify  { challengeId, code? | token?, callback? }
 * Finishes an email change for the signed-in account. The challenge must have been started by that
 * same account; anything else reads as `expired`.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

    const appUrl = accountEmailOrigin(request);
    if (!appUrl) return json({ error: 'temporarily_unavailable' }, 503);

    const session = await getCurrentSession();
    if (!session) return json({ error: 'unauthorized' }, 401);

    const limit = await checkAuthRateLimit('verify_per_ip', requestIp(request));
    if (!limit.allowed) {
        if (limit.reason === 'unavailable') return json({ error: 'temporarily_unavailable' }, 503);
        return json({ error: 'retry_later', reason: 'rate_limited', retryAfter: new Date(Date.now() + limit.retryAfterSeconds * 1000).toISOString() }, 429);
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        body = null;
    }
    const parsed = parseChallengeProof(body);
    if (!parsed) {
        logEvent('warn', 'auth.email.change-failed', { proof: 'unknown', reason: 'invalid' });
        return json({ error: 'invalid' }, 400);
    }
    const { challengeId, proof } = parsed;
    const account = accountFingerprint(session.id);

    const consumed = await consumeEmailChallenge(challengeId, proof, 'email_change', session.id);
    if (!consumed.ok) {
        logEvent('warn', 'auth.email.change-failed', { proof: proof.kind, reason: consumed.reason, account });
        return json({ error: consumed.reason === 'unknown' ? 'expired' : consumed.reason }, 400);
    }
    if (consumed.userId !== session.id) {
        logEvent('warn', 'auth.email.change-failed', { proof: proof.kind, reason: 'wrong_account', account });
        return json({ error: 'expired' }, 400);
    }

    let confirmed;
    try {
        confirmed = await confirmEmailForAccount(session.id, consumed.email, session.sessionVersion);
    } catch (error) {
        // The account became unavailable or the session was revoked before the write.
        if (error instanceof Error && error.message === 'account not found') {
            logEvent('warn', 'auth.email.change-failed', { proof: proof.kind, reason: 'account_missing', account });
            return json({ error: 'expired' }, 400);
        }
        throw error;
    }
    if (!confirmed.ok) {
        logEvent('warn', 'auth.email.change-failed', { proof: proof.kind, reason: confirmed.reason, account });
        return json({ error: confirmed.reason }, 400);
    }

    const hadPrevious = confirmed.previousEmail !== null;
    logEvent('info', 'auth.email.changed', { hadPrevious, proof: proof.kind, account, ...(confirmed.folded ? { folded: true } : {}) });
    // Re-confirming the same address changes nothing, so there is nobody to warn.
    if (confirmed.previousEmail && normalizeEmailAddress(confirmed.previousEmail) !== normalizeEmailAddress(consumed.email)) {
        await notifyPreviousAddress(confirmed.previousEmail, appUrl);
    }
    const callback = typeof body === 'object' && body !== null && 'callback' in body && typeof body.callback === 'string' ? body.callback : null;
    // The code form sends its callback; the emailed link has none, so fall back to the one saved at start.
    const next = safeCallbackPath(callback) ?? savedEmailCallback(request, EMAIL_CHANGE_CALLBACK_COOKIE) ?? '/account';
    return clearEmailCallbackCookie(json({ next }), request, EMAIL_CHANGE_CALLBACK_COOKIE);
}

export const POST = observeRoute('/api/account/email/verify', handlePOST);
