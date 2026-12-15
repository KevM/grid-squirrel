import { NextRequest, NextResponse } from 'next/server';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { PASSKEY_OFFER_COOKIE, PASSKEY_OFFER_COOKIE_SECONDS } from '@/lib/accounts/passkey-offer-cookie';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { observeRoute } from '@/lib/observability';
import { isCrossOriginRequest, isSecureRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/** POST /api/account/passkey-offer-seen: remember on this device that the passkey offer was answered. */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const response = new NextResponse(null, { status: 204 });
    response.cookies.set(PASSKEY_OFFER_COOKIE, '1', {
        secure: isSecureRequest(request), maxAge: PASSKEY_OFFER_COOKIE_SECONDS, path: '/', sameSite: 'lax',
    });
    return response;
}

export const POST = observeRoute('/api/account/passkey-offer-seen', handlePOST);
