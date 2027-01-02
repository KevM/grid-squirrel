import type { NextRequest } from 'next/server';
import { startEmailRequest } from '@/lib/accounts/start-email-request';
import { observeRoute } from '@/lib/observability';
import { getCurrentUser } from '@/lib/auth-checks';

export const dynamic = 'force-dynamic';

/**
 * POST /api/account/email  { email, callback? }
 * Emails a confirmation link and code to the address a signed-in account wants as its sign-in email.
 * The challenge is bound to the session's account, so another account cannot finish it. A safe
 * `callback` is saved in a cookie so the emailed link, which carries none, can return to it.
 */
export const POST = observeRoute('/api/account/email', (request: NextRequest) =>
    startEmailRequest(request, { purpose: 'email_change', currentUser: getCurrentUser }));
