import { timingSafeEqual } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import {
    CARRYOVER_NONCE_PATH, carryoverNext, carryoverNonceCookieName, carryoverRedirect, logCarryoverError,
} from '@/lib/accounts/carry-over';
import { claimCarryover, hashCarryoverSecret } from '@/lib/accounts/session-carryover-repo';
import { canonicalAppOrigin, isLegacyHostRequest, legacyAppOrigin } from '@/lib/domain-move';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isSecureRequest } from '@/lib/request-security';
import { issueWebSession } from '@/lib/web-session';

export const dynamic = 'force-dynamic';

function sameHash(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
}

function reject(reason: string): void {
    logEvent('warn', 'accounts.carryover.rejected', { reason });
}

/** Redirects to `path`, clearing this flow's nonce cookie when its name is known. */
function finish(request: NextRequest, canonical: string, path: string, nonceHash?: string): NextResponse {
    const response = carryoverRedirect(new URL(path, canonical));
    if (nonceHash === undefined) return response;
    response.cookies.set(carryoverNonceCookieName(nonceHash), '', {
        httpOnly: true,
        sameSite: 'lax',
        secure: isSecureRequest(request),
        path: CARRYOVER_NONCE_PATH,
        maxAge: 0,
    });
    return response;
}

/**
 * GET /carry-over/finish?code=  (new host only)
 * Redeems the single-use code for a session, but only in the browser that holds the matching nonce.
 * Every outcome is a redirect to `next`; a failed carry-over just leaves the person signed out.
 */
async function handleGET(request: NextRequest): Promise<NextResponse> {
    const canonical = canonicalAppOrigin();
    if (!canonical || !legacyAppOrigin()) return carryoverRedirect(new URL('/', request.url));
    if (isLegacyHostRequest(request)) return carryoverRedirect(new URL('/', canonical));

    const code = request.nextUrl.searchParams.get('code');
    if (!code) {
        reject('unknown');
        return finish(request, canonical, '/');
    }

    let claim;
    try {
        claim = await claimCarryover(code);
    } catch (error) {
        logCarryoverError(error);
        return finish(request, canonical, '/');
    }
    if (!claim.ok) {
        reject(claim.reason);
        return finish(request, canonical, '/');
    }
    const next = carryoverNext(claim.nextPath);

    const nonce = request.cookies.get(carryoverNonceCookieName(claim.nonceHash))?.value;
    if (!nonce || !sameHash(hashCarryoverSecret(nonce), claim.nonceHash)) {
        reject('nonce_mismatch');
        return finish(request, canonical, next, claim.nonceHash);
    }

    try {
        const issued = await issueWebSession(claim.userId, request, 'carry-over', undefined, {
            continuingSessionVersion: claim.sessionVersion,
            // Same sid and sign-in time as the old host's cookie, so signing out on either host
            // revokes both and the absolute session cap does not restart.
            ...(claim.sessionId !== null && claim.originalIat !== null
                ? { sessionId: claim.sessionId, originalIat: claim.originalIat }
                : {}),
        });
        if (!issued) {
            reject('stale_session');
            return finish(request, canonical, next, claim.nonceHash);
        }
    } catch (error) {
        logCarryoverError(error);
        return finish(request, canonical, next, claim.nonceHash);
    }
    logEvent('info', 'accounts.carryover.redeemed', { account: accountFingerprint(claim.userId) });
    return finish(request, canonical, next, claim.nonceHash);
}

export const GET = observeRoute('/carry-over/finish', handleGET);
