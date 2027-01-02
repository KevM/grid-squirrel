import type { NextRequest } from 'next/server';
import { startEmailRequest } from '@/lib/accounts/start-email-request';
import { observeRoute } from '@/lib/observability';

export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/email/start  { email, callback? }
 * Emails a sign-in link and code. The answer is the same for every address that can be tried, so it
 * never says whether an account exists; only quota and rate limits show.
 */
export const POST = observeRoute('/api/auth/email/start', (request: NextRequest) =>
    startEmailRequest(request, { purpose: 'sign_in' }));
