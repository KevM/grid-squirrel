import { NextRequest, NextResponse } from 'next/server';
import { json } from '@/lib/accounts/passkey-http';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { createMobileConnectTicket } from '@/lib/accounts/mobile-connect-ticket-repo';
import { getCurrentSession } from '@/lib/auth-checks';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';

export const dynamic = 'force-dynamic';

/**
 * POST /api/mobile/connect-ticket
 * The signed-in iOS app asks for a single-use ticket (valid ten minutes) and opens the Tesla
 * login sheet with it, so the Tesla login is bound to this account. The app logs never record the ticket; it does appear in the
 * `/login` request URL (platform request logs), where it is short-lived and single-use.
 */
async function handlePOST(request: NextRequest): Promise<NextResponse> {
    if (!accountsSignInEnabled()) return json({ error: 'not_found' }, 404);
    if (isCrossOriginRequest(request)) return json({ error: 'forbidden' }, 403);
    const session = await getCurrentSession();
    if (!session) return json({ error: 'unauthorized' }, 401);

    const ticket = await createMobileConnectTicket({ userId: session.id, sessionVersion: session.sessionVersion });
    logEvent('info', 'accounts.mobile-connect-ticket.issued', { account: accountFingerprint(session.id) });
    return json({ ticket });
}

export const POST = observeRoute('/api/mobile/connect-ticket', handlePOST);
