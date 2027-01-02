import type { NextRequest } from 'next/server';
import { parseChallengeProof } from './parse-challenge-proof';
import { checkAuthRateLimit, requestIp } from '../auth-rate-limit';
import { logEvent } from '../observability';
import { json } from './email-request';

export async function readEmailProof(request: NextRequest, failureEvent: 'auth.email.verify-failed' | 'auth.email.change-failed') {
    const limit = await checkAuthRateLimit('verify_per_ip', requestIp(request));
    if (!limit.allowed) {
        if (limit.reason === 'unavailable') return json({ error: 'temporarily_unavailable' }, 503);
        return json({ error: 'retry_later', reason: 'rate_limited', retryAfter: new Date(Date.now() + limit.retryAfterSeconds * 1000).toISOString() }, 429);
    }

    let body: unknown;
    try {
        body = await request.json();
    } catch {
        body = null;
    }
    const parsed = parseChallengeProof(body);
    if (!parsed) {
        logEvent('warn', failureEvent, { proof: 'unknown', reason: 'invalid' });
        return json({ error: 'invalid' }, 400);
    }
    return { ...parsed, body };
}
