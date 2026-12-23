import { NextRequest, NextResponse } from 'next/server';
import { accountForConfirmedEmail } from '@/lib/accounts/account-for-email';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { listPasskeySummaries } from '@/lib/accounts/passkey-repo';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { consumeEmailChallenge } from '@/lib/accounts/email-challenge-repo';
import { parseChallengeProof } from '@/lib/accounts/parse-challenge-proof';
import { checkAuthRateLimit, requestIp } from '@/lib/auth-rate-limit';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { clearEmailCallbackCookie, savedEmailCallback, SIGN_IN_CALLBACK_COOKIE } from '@/lib/accounts/email-callback-cookie';
import { PASSKEY_OFFER_COOKIE } from '@/lib/accounts/passkey-offer-cookie';
import { UserRepo } from '@/lib/user-repo';
import { issueWebSession } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

/** Reasons after which the challenge can never succeed, so the saved callback has no use. */
const TERMINAL_REASONS: ReadonlySet<string> = new Set(['expired', 'too_many_attempts', 'used']);
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

function clearCallbackCookie(request: NextRequest, response: NextResponse): NextResponse {
    return clearEmailCallbackCookie(response, request, SIGN_IN_CALLBACK_COOKIE);
}

/** A first-time device on a passkey host, for an account with no passkey, is offered one once. */
async function shouldOfferPasskey(request: NextRequest, userId: string): Promise<boolean> {
    if (!passkeysAvailable(request) || request.cookies.has(PASSKEY_OFFER_COOKIE)) return false;
    try {
        return (await listPasskeySummaries(userId)).length === 0;
    } catch {
        // The offer is a courtesy: never fail a sign-in that already succeeded.
        return false;
    }
}

/**
 * POST /api/auth/email/verify  { challengeId, code? | token? }
 * Consumes a sign-in challenge and starts a session for the account that owns the address.
 * Reasons are reported as stored, except `unknown`, which reads as `expired` so an id probe learns nothing.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);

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
        logEvent('warn', 'auth.email.verify-failed', { proof: 'unknown', reason: 'invalid' });
        return json({ error: 'invalid' }, 400);
    }
    const { challengeId, proof } = parsed;

    const consumed = await consumeEmailChallenge(challengeId, proof, 'sign_in');
    if (!consumed.ok) {
        logEvent('warn', 'auth.email.verify-failed', { proof: proof.kind, reason: consumed.reason });
        const error = consumed.reason === 'unknown' ? 'expired' : consumed.reason;
        const response = json({ error }, 400);
        return TERMINAL_REASONS.has(error) ? clearCallbackCookie(request, response) : response;
    }
    // Email-change challenges are finished by their own route, which knows the signed-in account.
    if (consumed.purpose !== 'sign_in') {
        logEvent('warn', 'auth.email.verify-failed', { purpose: consumed.purpose, proof: proof.kind, reason: 'wrong_purpose' });
        return clearCallbackCookie(request, json({ error: 'expired' }, 400));
    }

    const account = await accountForConfirmedEmail(consumed.email).catch((error: unknown) => {
        if ((error as { code?: string } | null)?.code === 'GS001') return null;
        throw error;
    });
    if (!account) {
        logEvent('warn', 'emergency.blocked', { control: 'registration_paused' });
        return clearCallbackCookie(request, json({ error: 'temporarily_unavailable' }, 503));
    }
    const { userId, match } = account;
    if (match === 'inactive' || !(await new UserRepo().isActive(userId))) {
        logEvent('warn', 'auth.email.verify-failed', {
            purpose: consumed.purpose, proof: proof.kind, reason: 'inactive_account', account: accountFingerprint(userId),
        });
        return clearCallbackCookie(request, json({ error: 'expired' }, 400));
    }

    if (!await issueWebSession(userId, request, 'email')) {
        return clearCallbackCookie(request, json({ error: 'expired' }, 400));
    }
    logEvent('info', 'auth.email.verified', { purpose: consumed.purpose, proof: proof.kind, match, account: accountFingerprint(userId) });

    const callback = savedEmailCallback(request, SIGN_IN_CALLBACK_COOKIE) ?? '/account';
    // `offerPasskey` is the same decision for the iOS app, which shows its own offer instead of following `next`.
    const offerPasskey = await shouldOfferPasskey(request, userId);
    const next = offerPasskey ? `/account/passkey-offer?next=${encodeURIComponent(callback)}` : callback;
    return clearCallbackCookie(request, json({ next, offerPasskey }));
}

export const POST = observeRoute('/api/auth/email/verify', handlePOST);
