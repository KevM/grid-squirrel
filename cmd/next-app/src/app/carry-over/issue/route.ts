import { NextRequest, NextResponse } from 'next/server';
import { getCurrentSession } from '@/lib/auth-checks';
import { verifySiteToken } from '@/lib/auth-jwt';
import { carryoverNext, carryoverRedirect, isSpeculativeCarryover, logCarryoverError } from '@/lib/accounts/carry-over';
import { createCarryover } from '@/lib/accounts/session-carryover-repo';
import { canonicalAppOrigin, CARRY_OVER_FINISH_PATH, isLegacyHostRequest, legacyAppOrigin } from '@/lib/domain-move';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isSecureRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

const NONCE_HASH = /^[a-f0-9]{64}$/;

/**
 * GET /carry-over/issue?nonce=&next=  (old host only)
 * Trades the old host's session for a one-time code bound to the nonce, and hands it to the new host.
 */
async function handleGET(request: NextRequest): Promise<NextResponse> {
    const next = carryoverNext(request.nextUrl.searchParams.get('next'));
    const canonical = canonicalAppOrigin();
    if (!canonical || !legacyAppOrigin()) return carryoverRedirect(new URL(next, request.url));

    const nonce = request.nextUrl.searchParams.get('nonce') ?? '';
    if (!isLegacyHostRequest(request) || !NONCE_HASH.test(nonce) || isSpeculativeCarryover(request)) {
        return carryoverRedirect(new URL(next, canonical));
    }

    try {
        const session = await getCurrentSession();
        if (!session) {
            logEvent('info', 'accounts.carryover.rejected', { reason: 'no_session' });
            const response = carryoverRedirect(new URL(next, canonical));
            // A signed-out or revoked cookie would send every later old-host visit round this loop again.
            if (request.cookies.has('site_auth')) {
                response.cookies.set('site_auth', '', {
                    httpOnly: true, sameSite: 'lax', secure: isSecureRequest(request), path: '/', maxAge: 0,
                });
            }
            return response;
        }

        // The session was just validated, so its token verifies; the sid and sign-in time ride along.
        const token = request.cookies.get('site_auth')?.value;
        const decoded = token ? verifySiteToken(token) : null;
        const code = await createCarryover({
            userId: session.id,
            sessionVersion: session.sessionVersion,
            nonceHash: nonce,
            nextPath: next,
            ...(decoded?.sid !== undefined && decoded.orig_iat !== undefined
                ? { sessionId: decoded.sid, originalIat: decoded.orig_iat }
                : {}),
        });
        logEvent('info', 'accounts.carryover.issued', { account: accountFingerprint(session.id) });
        const finish = new URL(CARRY_OVER_FINISH_PATH, canonical);
        finish.searchParams.set('code', code);
        return carryoverRedirect(finish);
    } catch (error) {
        logCarryoverError(error);
        return carryoverRedirect(new URL(next, canonical));
    }
}

export const GET = observeRoute('/carry-over/issue', handleGET);
