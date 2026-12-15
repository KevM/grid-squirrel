import { NextRequest, NextResponse } from 'next/server';
import { getCurrentSession } from '@/lib/auth-checks';
import {
    CARRYOVER_NONCE_MAX_AGE_SECONDS, CARRYOVER_NONCE_PATH,
    carryoverNext, carryoverNonceCookieName, carryoverRedirect, clearCarryoverNonce, isSpeculativeCarryover,
    logCarryoverError, MAX_PENDING_CARRYOVER_NONCES, pendingCarryoverNonceNames,
} from '@/lib/accounts/carry-over';
import { hashCarryoverSecret, newCarryoverSecret } from '@/lib/accounts/session-carryover-repo';
import {
    canonicalAppOrigin, CARRY_OVER_ISSUE_PATH, CARRY_OVER_START_PATH, isLegacyHostRequest, legacyAppOrigin,
} from '@/lib/domain-move';
import { observeRoute } from '@/lib/observability';
import { isSecureRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * GET /carry-over/start?next=  (new host)
 * Remembers this browser with a nonce cookie, then asks the old host to vouch for its session.
 */
async function handleGET(request: NextRequest): Promise<NextResponse> {
    const next = carryoverNext(request.nextUrl.searchParams.get('next'));
    const canonical = canonicalAppOrigin();
    const legacy = legacyAppOrigin();
    if (!canonical || !legacy) return carryoverRedirect(new URL(next, request.url));

    if (isLegacyHostRequest(request)) {
        return carryoverRedirect(new URL(`${CARRY_OVER_START_PATH}?next=${encodeURIComponent(next)}`, canonical));
    }
    if (isSpeculativeCarryover(request)) return carryoverRedirect(new URL(next, canonical));
    const pending = pendingCarryoverNonceNames(request);
    if (pending.length >= MAX_PENDING_CARRYOVER_NONCES) {
        const response = carryoverRedirect(new URL(next, canonical));
        for (const name of pending) clearCarryoverNonce(response, name, isSecureRequest(request));
        return response;
    }
    try {
        if (await getCurrentSession()) return carryoverRedirect(new URL(next, canonical));
    } catch (error) {
        logCarryoverError(error);
        return carryoverRedirect(new URL(next, canonical));
    }

    const nonce = newCarryoverSecret();
    const issue = new URL(CARRY_OVER_ISSUE_PATH, legacy);
    const nonceHash = hashCarryoverSecret(nonce);
    issue.searchParams.set('nonce', nonceHash);
    issue.searchParams.set('next', next);
    const response = carryoverRedirect(issue);
    response.cookies.set(carryoverNonceCookieName(nonceHash), nonce, {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureRequest(request),
        path: CARRYOVER_NONCE_PATH,
        maxAge: CARRYOVER_NONCE_MAX_AGE_SECONDS,
    });
    return response;
}

export const GET = observeRoute('/carry-over/start', handleGET);
