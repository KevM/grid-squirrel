import { Resend } from 'resend';
import { errorFields, logEvent } from '../observability';
import { EMAIL_FROM, EMAIL_REPLY_TO, mayEmail, normalizeEmailAddress } from './email-config';

export const EMAIL_CATEGORIES = ['sign_in', 'email_change', 'test'] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export interface OutgoingEmail {
    to: string;
    subject: string;
    /** Always sent: code autofill needs the plain-text part. */
    text: string;
    html: string;
    category: EmailCategory;
    idempotencyKey?: string;
}

export type SendEmailResult =
    | { status: 'sent'; id: string }
    | { status: 'suppressed' }
    | { status: 'quota_exceeded'; retryAfter: Date }
    | { status: 'failed' };

/** Resend's free-plan quotas reset at fixed UTC boundaries. Other error names are not quota errors. */
export function quotaRetryAfter(errorName: string, now: Date): Date | undefined {
    if (errorName === 'daily_quota_exceeded') {
        return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
    }
    if (errorName === 'monthly_quota_exceeded') {
        return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
    }
    return undefined;
}

export async function sendEmail(message: OutgoingEmail, now: Date = new Date()): Promise<SendEmailResult> {
    const { category } = message;
    const to = normalizeEmailAddress(message.to);

    if (!mayEmail(to)) {
        logEvent('info', 'email.send.suppressed', { category });
        return { status: 'suppressed' };
    }

    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
        logEvent('error', 'email.send.unconfigured', { category });
        return { status: 'failed' };
    }

    const resend = new Resend(apiKey);
    const payload = {
        from: EMAIL_FROM,
        replyTo: EMAIL_REPLY_TO,
        to,
        subject: message.subject,
        text: message.text,
        html: message.html,
        tags: [{ name: 'category', value: category }],
    };

    try {
        const { data, error } = message.idempotencyKey
            ? await resend.emails.send(payload, { idempotencyKey: message.idempotencyKey })
            : await resend.emails.send(payload);

        if (error) {
            const retryAfter = quotaRetryAfter(error.name, now);
            if (retryAfter) {
                logEvent('warn', 'email.send.quota-exceeded', { category, errorName: error.name });
                return { status: 'quota_exceeded', retryAfter };
            }
            logEvent('error', 'email.send.failed', { category, errorName: error.name });
            return { status: 'failed' };
        }

        logEvent('info', 'email.send.sent', { category, resendId: data.id });
        return { status: 'sent', id: data.id };
    } catch (error) {
        logEvent('error', 'email.send.failed', { category, ...errorFields(error) });
        return { status: 'failed' };
    }
}
