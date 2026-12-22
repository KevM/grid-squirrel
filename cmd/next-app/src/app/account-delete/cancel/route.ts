import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth-checks';
import { accountFingerprint, logEvent, observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

/** Records the Cancel click for the deletion funnel, then returns to the profile page. */
async function handleGET(): Promise<NextResponse> {
    const user = await getCurrentUser();
    if (user) {
        logEvent('info', 'user.account-deletion.cancelled', { accountId: accountFingerprint(user.id) });
    }
    // Behind a proxy the request URL can name the internal server. Stay on the browser's origin.
    return new NextResponse(null, { status: 303, headers: { Location: '/profile' } });
}

export const GET = observeRoute<NextRequest, NextResponse>('/account-delete/cancel', handleGET);
