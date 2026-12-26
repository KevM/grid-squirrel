import { isUserAdmin } from '@/lib/auth-checks';
import { NextResponse } from 'next/server';
import { resolveReauthReason } from '@/lib/reauth';
import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { passkeysAvailable } from '@/lib/accounts/webauthn-config';
import { observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

async function handler(request: Request): Promise<NextResponse> {
    const reason = await resolveReauthReason({ log: false, allowHomeRead: true });
    const accounts = accountsSignInEnabled();
    // The iOS app reads this header on every status answer; off, no response carries it.
    const headers: Record<string, string> = { 'Cache-Control': 'private, no-store' };
    if (accounts) headers['X-Accounts-Sign-In'] = 'on';
    // The reason is part of the switch-on contract; off, the bodies are exactly as before.
    const withReason = accounts ? { reason } : {};
    if (!reason) {
        if (process.env.NODE_ENV === 'development' && await isUserAdmin()) headers['X-Style-Guide'] = 'on';
        return new NextResponse(null, { status: 204, headers });
    }
    if (reason === 'signed-out' || reason === 'session-expired') {
        const withPasskeys = accounts ? { passkeys: passkeysAvailable(request) } : {};
        return NextResponse.json({ error: 'Unauthorized', reason, ...withPasskeys }, { status: 401, headers });
    }
    if (reason === 'email-unconfirmed') {
        return NextResponse.json({ error: 'Confirm your email to continue.', code: 'EMAIL_CONFIRMATION_REQUIRED', reason }, { status: 409, headers });
    }
    if (reason === 'tesla-connect') {
        return NextResponse.json({ error: 'Connect Tesla to continue.', code: 'TESLA_CONNECTION_REQUIRED', reason }, { status: 409, headers });
    }
    return NextResponse.json({ error: 'Reconnect Tesla to update your data.', code: 'TESLA_CONNECTION_REQUIRED', ...withReason }, { status: 409, headers });
}

export const GET = observeRoute('/api/auth/status', async (request: Request) => handler(request));
