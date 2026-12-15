import { NextRequest, NextResponse } from 'next/server';
import { listPasskeySummaries } from '@/lib/accounts/passkey-repo';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { getCurrentUser } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

/** GET /api/account/passkeys: the signed-in account's passkeys. Public keys never leave the server. */
async function handleGET(request: NextRequest): Promise<NextResponse> {
    if (!passkeysAvailable(request)) return notFound();
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);
    return json({ passkeys: await listPasskeySummaries(user.id) });
}

export const GET = observeRoute('/api/account/passkeys', handleGET);
