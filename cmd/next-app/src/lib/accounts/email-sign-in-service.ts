import { checkAuthRateLimit, type AuthLimit } from '@/lib/auth-rate-limit';
import { normalizeEmailAddress } from '@/lib/email/email-config';
import { sendEmail } from '@/lib/email/send-email';
import { logEvent } from '@/lib/observability';
import { createEmailChallenge, type ChallengePurpose } from './email-challenge-repo';
import { buildChallengeEmail } from './sign-in-email';

export type StartEmailChallengeResult =
    | { status: 'sent'; challengeId: string }
    | { status: 'retry_later'; retryAfter: Date; reason: 'quota' | 'rate_limited' }
    | { status: 'unavailable' }
    | { status: 'invalid_email' };

/** Longest address SMTP allows. */
export const MAX_EMAIL_LENGTH = 254;

// Accept one ASCII mailbox, with dot-separated local atoms and DNS labels.
const LOCAL_ATOM = /^[a-zA-Z0-9!#$%&'*+/=?^_`{|}~-]+$/;
const DOMAIN_LABEL = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

function looksLikeEmail(address: string): boolean {
    if (address.length > MAX_EMAIL_LENGTH) return false;
    const [local, domain, extra] = address.split('@');
    if (extra !== undefined || !domain || local.length > 64) return false;
    const labels = domain.split('.');
    return local.split('.').every(atom => LOCAL_ATOM.test(atom))
        && labels.length > 1 && labels.every(label => DOMAIN_LABEL.test(label));
}

type Outcome = 'sent' | 'suppressed' | 'failed' | 'quota_exceeded' | 'rate_limited' | 'invalid';

function logRequested(purpose: ChallengePurpose, outcome: Outcome): void {
    logEvent('info', 'auth.email.requested', { purpose, outcome });
}

/**
 * Starts an emailed challenge. A suppressed or failed send still reports `sent`, so the answer never
 * tells a caller whether an address can receive mail; quota and rate limits do show, because they
 * are the same for every address.
 */
export async function startEmailChallenge(input: {
    purpose: ChallengePurpose;
    email: string;
    userId?: string;
    ip: string;
    appUrl: string;
}): Promise<StartEmailChallengeResult> {
    const { purpose } = input;
    if (!looksLikeEmail(input.email.trim())) {
        logRequested(purpose, 'invalid');
        return { status: 'invalid_email' };
    }
    const address = normalizeEmailAddress(input.email);

    const checks: [AuthLimit, string][] = [['send_per_ip', input.ip], ['send_per_address', address]];
    for (const [limit, subject] of checks) {
        const verdict = await checkAuthRateLimit(limit, subject);
        if (verdict.allowed) continue;
        if (verdict.reason === 'unavailable') return { status: 'unavailable' };
        logRequested(purpose, 'rate_limited');
        return { status: 'retry_later', retryAfter: new Date(Date.now() + verdict.retryAfterSeconds * 1000), reason: 'rate_limited' };
    }

    const { challengeId, linkToken, code } = await createEmailChallenge({
        purpose, email: input.email, ...(input.userId ? { userId: input.userId } : {}),
    });
    const origin = new URL(input.appUrl);
    const link = `${origin.origin}/sign-in/link?c=${challengeId}&t=${linkToken}${purpose === 'email_change' ? '&p=change' : ''}`;
    const message = buildChallengeEmail({ purpose, code, link, rpHost: origin.host });

    const result = await sendEmail({ to: address, ...message, category: purpose });
    if (result.status === 'quota_exceeded') {
        logRequested(purpose, 'quota_exceeded');
        return { status: 'retry_later', retryAfter: result.retryAfter, reason: 'quota' };
    }
    logRequested(purpose, result.status);
    return { status: 'sent', challengeId };
}
