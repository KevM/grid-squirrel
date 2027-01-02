import { NextRequest, NextResponse } from 'next/server';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { getCurrentUser } from '@/lib/auth-checks';
import { flushLogEvents, logEvent, observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { parseTeslaAppId } from '@/lib/tesla-apps';
import * as accountOps from '@/lib/user-repo';

async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return notFound();
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);

    const repo = accountOps;
    // A failed telemetry lookup must never prevent removal of credentials.
    const connectionClient = parseTeslaAppId(await repo.getConnectionClient(user.id).catch(() => null));
    let outcome: Awaited<ReturnType<typeof accountOps['disconnectTesla']>> | 'failed';
    try {
        outcome = await repo.disconnectTesla(user.id);
    } catch {
        outcome = 'failed';
    }
    logEvent(outcome === 'failed' ? 'error' : 'info', 'account.tesla.disconnect', { outcome, connectionClient });
    flushLogEvents();
    if (outcome === 'disconnected') return new NextResponse(null, { status: 204 });
    if (outcome === 'battery_saver_active') return json({ error: outcome }, 423);
    return json({ error: outcome }, outcome === 'already_disconnected' ? 409 : 500);
}

export const POST = observeRoute('/api/account/tesla/disconnect', handlePOST);
