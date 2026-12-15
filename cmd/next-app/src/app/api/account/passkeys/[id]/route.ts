import { NextRequest, NextResponse } from 'next/server';
import { deletePasskey } from '@/lib/accounts/passkey-repo';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { getCurrentUser } from '@/lib/auth-checks';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/** DELETE /api/account/passkeys/:id: removes one of the signed-in account's passkeys; 404 for anyone else's. */
async function handleDELETE(request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);

    const { id } = await context.params;
    if (!(await deletePasskey(user.id, id))) return json({ error: 'not_found' }, 404);
    logEvent('info', 'auth.passkey.removed', { account: accountFingerprint(user.id) });
    return new NextResponse(null, { status: 204 });
}

// observeRoute passes only the request on, so the route context is closed over.
export const DELETE = (request: NextRequest, context: { params: Promise<{ id: string }> }): Promise<NextResponse> =>
    observeRoute('/api/account/passkeys/[id]', (observed: NextRequest) => handleDELETE(observed, context))(request);
