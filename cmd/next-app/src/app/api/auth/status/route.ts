import { NextResponse } from 'next/server';
import { resolveReauthReason } from '@/lib/reauth';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

async function handler(): Promise<NextResponse> {
    const reason = await resolveReauthReason({ log: false });
    const headers = { 'Cache-Control': 'private, no-store' };
    // The reason is part of the switch-on contract; off, the bodies are exactly as before.
    const withReason = accountsSignInEnabled() ? { reason } : {};
    if (!reason) return new NextResponse(null, { status: 204, headers });
    if (reason === 'signed-out' || reason === 'session-expired') {
        return NextResponse.json({ error: 'Unauthorized', reason }, { status: 401, headers });
    }
    if (reason === 'email-unconfirmed') {
        return NextResponse.json({ error: 'Confirm your email to continue.', code: 'EMAIL_CONFIRMATION_REQUIRED', reason }, { status: 409, headers });
    }
    if (reason === 'tesla-connect') {
        return NextResponse.json({ error: 'Connect Tesla to continue.', code: 'TESLA_CONNECTION_REQUIRED', reason }, { status: 409, headers });
    }
    return NextResponse.json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED', ...withReason }, { status: 409, headers });
}

export const GET = observeRoute('/api/auth/status', async () => handler());
