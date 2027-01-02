import type { NextRequest, NextResponse } from 'next/server';
import { accountEmailOrigin } from './account-email-origin';
import { EMAIL_CHANGE_CALLBACK_COOKIE, SIGN_IN_CALLBACK_COOKIE, setEmailCallbackCookie } from './email-callback-cookie';
import { MAX_EMAIL_LENGTH, startEmailChallenge } from './email-sign-in-service';
import { requestIp } from '../auth-rate-limit';
import { json, rejectEmailRequest } from './email-request';

type Flow = { purpose: 'sign_in' } | {
    purpose: 'email_change';
    currentUser: () => Promise<{ id: string } | null>;
};

export async function startEmailRequest(request: NextRequest, flow: Flow): Promise<NextResponse> {
    const denied = rejectEmailRequest(request);
    if (denied) return denied;
    const appUrl = accountEmailOrigin(request);
    if (!appUrl) return json({ error: 'temporarily_unavailable' }, 503);

    const user = flow.purpose === 'email_change' ? await flow.currentUser() : null;
    if (flow.purpose === 'email_change' && !user) return json({ error: 'unauthorized' }, 401);
    const cookie = flow.purpose === 'email_change' ? EMAIL_CHANGE_CALLBACK_COOKIE : SIGN_IN_CALLBACK_COOKIE;

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        return json({ error: 'invalid_email' }, 400);
    }
    const { email, callback } = (typeof body === 'object' && body !== null ? body : {}) as { email?: unknown; callback?: unknown };
    if (typeof email !== 'string' || email.length > MAX_EMAIL_LENGTH + 16) return json({ error: 'invalid_email' }, 400);

    const result = await startEmailChallenge({
        purpose: flow.purpose,
        email,
        ...(user ? { userId: user.id } : {}),
        ip: requestIp(request),
        appUrl,
    });
    switch (result.status) {
        case 'invalid_email': return json({ error: 'invalid_email' }, 400);
        case 'unavailable': return json({ error: 'temporarily_unavailable' }, 503);
        case 'retry_later': return json({ error: 'retry_later', reason: result.reason, retryAfter: result.retryAfter.toISOString() }, 429);
        case 'sent': return setEmailCallbackCookie(json({ challengeId: result.challengeId }), request, cookie, callback);
    }
}
