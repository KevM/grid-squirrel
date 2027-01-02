import { json, rejectEmailRequest } from '@/lib/accounts/email-request';
import { readEmailProof } from '@/lib/accounts/verify-email-request';
import { NextRequest, NextResponse } from 'next/server';
import { confirmEmailForAccount } from '@/lib/accounts/account-for-email';
import { accountEmailOrigin } from '@/lib/accounts/account-email-origin';
import { clearEmailCallbackCookie, EMAIL_CHANGE_CALLBACK_COOKIE, savedEmailCallback } from '@/lib/accounts/email-callback-cookie';
import { consumeEmailChallenge } from '@/lib/accounts/email-challenge-repo';
import { buildEmailChangedNotice } from '@/lib/accounts/sign-in-email';
import { getCurrentSession } from '@/lib/auth-checks';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { sendEmail } from '@/lib/email/send-email';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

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
    const denied = rejectEmailRequest(request);
    if (denied) return denied;

    const appUrl = accountEmailOrigin(request);
    if (!appUrl) return json({ error: 'temporarily_unavailable' }, 503);

    const session = await getCurrentSession();
    if (!session) return json({ error: 'unauthorized' }, 401);

    const parsed = await readEmailProof(request, 'auth.email.change-failed');
    if (parsed instanceof NextResponse) return parsed;
    const { challengeId, proof, body } = parsed;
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
