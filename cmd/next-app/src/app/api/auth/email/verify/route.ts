import { NextRequest, NextResponse } from 'next/server';
import { accountForConfirmedEmail } from '@/lib/accounts/account-for-email';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { consumeEmailChallenge } from '@/lib/accounts/email-challenge-repo';
import { checkAuthRateLimit, requestIp } from '@/lib/auth-rate-limit';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isSecureRequest } from '@/lib/request-security';
import { UserRepo } from '@/lib/user-repo';
import { issueWebSession, safeCallbackPath } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

const MAX_RAW_CODE_LENGTH = 16;
const MAX_TOKEN_LENGTH = 64;
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

function json(body: Record<string, unknown>, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: NO_STORE });
}

function parseProof(body: unknown): { challengeId: string; proof: { kind: 'link' | 'code'; secret: string } } | null {
    if (typeof body !== 'object' || body === null) return null;
    const { challengeId, code, token } = body as { challengeId?: unknown; code?: unknown; token?: unknown };
    if (typeof challengeId !== 'string' || challengeId.length > 64) return null;
    if (typeof token === 'string' && token.length > 0 && token.length <= MAX_TOKEN_LENGTH) {
        return { challengeId, proof: { kind: 'link', secret: token } };
    }
    if (typeof code === 'string' && code.length > 0 && code.length <= MAX_RAW_CODE_LENGTH) {
        // The repo does not normalise: spaces and dashes pasted with a code are dropped here.
        return { challengeId, proof: { kind: 'code', secret: code.replace(/\D/g, '') } };
    }
    return null;
}

/**
 * POST /api/auth/email/verify  { challengeId, code? | token? }
 * Consumes a sign-in challenge and starts a session for the account that owns the address.
 * Reasons are reported as stored, except `unknown`, which reads as `expired` so an id probe learns nothing.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return new NextResponse(null, { status: 404 });

    const limit = await checkAuthRateLimit('verify_per_ip', requestIp(request));
    if (!limit.allowed) {
        if (limit.reason === 'unavailable') return json({ error: 'temporarily_unavailable' }, 503);
        return json({ error: 'retry_later', retryAfter: new Date(Date.now() + limit.retryAfterSeconds * 1000).toISOString() }, 429);
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        body = null;
    }
    const parsed = parseProof(body);
    if (!parsed) {
        logEvent('warn', 'auth.email.verify-failed', { proof: 'unknown', reason: 'invalid' });
        return json({ error: 'invalid' }, 400);
    }
    const { challengeId, proof } = parsed;

    const consumed = await consumeEmailChallenge(challengeId, proof);
    if (!consumed.ok) {
        logEvent('warn', 'auth.email.verify-failed', { proof: proof.kind, reason: consumed.reason });
        return json({ error: consumed.reason === 'unknown' ? 'expired' : consumed.reason }, 400);
    }
    // Email-change challenges are finished by their own route, which knows the signed-in account.
    if (consumed.purpose !== 'sign_in') {
        logEvent('warn', 'auth.email.verify-failed', { purpose: consumed.purpose, proof: proof.kind, reason: 'wrong_purpose' });
        return json({ error: 'expired' }, 400);
    }

    const { userId, match } = await accountForConfirmedEmail(consumed.email);
    if (!(await new UserRepo().isActive(userId))) {
        logEvent('warn', 'auth.email.verify-failed', {
            purpose: consumed.purpose, proof: proof.kind, reason: 'inactive_account', account: accountFingerprint(userId),
        });
        return json({ error: 'expired' }, 400);
    }

    await issueWebSession(userId, request, 'email');
    logEvent('info', 'auth.email.verified', { purpose: consumed.purpose, proof: proof.kind, match, account: accountFingerprint(userId) });

    const next = safeCallbackPath(request.cookies.get('email_callback')?.value) ?? '/account';
    const response = json({ next });
    const expired = { httpOnly: true, secure: isSecureRequest(request), maxAge: 0, path: '/', sameSite: 'lax' } as const;
    response.cookies.set('email_challenge', '', expired);
    response.cookies.set('email_callback', '', expired);
    return response;
}

export const POST = observeRoute('/api/auth/email/verify', handlePOST);
