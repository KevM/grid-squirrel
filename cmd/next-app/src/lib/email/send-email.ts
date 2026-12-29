import { Resend } from 'resend';
import { errorFields, logEvent } from '../observability';
import { EMAIL_FROM, EMAIL_REPLY_TO, mayEmail, normalizeEmailAddress } from './email-config';

export const EMAIL_CATEGORIES = ['sign_in', 'email_change', 'passkey_added', 'test'] as const;
export type EmailCategory = (typeof EMAIL_CATEGORIES)[number];

export interface OutgoingEmail {
    to: string;
    subject: string;
    /** Always sent: code autofill needs the plain-text part. */
    text: string;
    html: string;
    category: EmailCategory;
    idempotencyKey?: string;
    inlineImage?: { filename: string; content: Buffer; contentId: string; contentType: 'image/jpeg' };
}

export type SendEmailResult =
    | { status: 'sent'; id: string }
    | { status: 'suppressed' }
    | { status: 'quota_exceeded'; retryAfter: Date }
    | { status: 'failed' };

/**
 * The SDK sets no fetch timeout. Sign-in waits on this call, so a stalled connection must
 * become `failed` long before Vercel's 60 s function cap.
 */
export const SEND_TIMEOUT_MS = 8_000;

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

/** Resend allows two sends a second; one retry after this wait clears a burst. */
const RATE_LIMIT_RETRY_MS = 1_100;

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function sendEmail(
    message: OutgoingEmail,
    now: Date = new Date(),
    sleep: (ms: number) => Promise<void> = wait,
): Promise<SendEmailResult> {
    const { category } = message;
    const to = normalizeEmailAddress(message.to);

    // Defense in depth: no header field ever carries a line break.
    for (const [field, value] of [['to', to], ['subject', message.subject]] as const) {
        if (/[\r\n]/.test(value)) {
            logEvent('error', 'email.send.failed', { category, errorName: 'invalid_header', field });
            return { status: 'failed' };
        }
    }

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
        ...(message.inlineImage && { attachments: [message.inlineImage] }),
        tags: [{ name: 'category', value: category }],
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('Resend send timed out')), SEND_TIMEOUT_MS);
    const { signal } = controller;
    try {
        // One timeout covers the first try, the wait and the retry.
        const options = message.idempotencyKey ? { idempotencyKey: message.idempotencyKey, signal } : { signal };
        const dispatch = () => resend.emails.send(payload, options);

        let response = await dispatch();
        if (response.error?.name === 'rate_limit_exceeded') {
            await sleep(RATE_LIMIT_RETRY_MS);
            response = await dispatch();
        }
        const { data, error } = response;

        if (error) {
            // The SDK reports its own aborted fetch as a plain `application_error`.
            if (signal.aborted) {
                logEvent('error', 'email.send.failed', { category, errorName: 'timeout' });
                return { status: 'failed' };
            }
            const retryAfter = quotaRetryAfter(error.name, now);
            if (retryAfter) {
                logEvent('warn', 'email.send.quota-exceeded', { category, errorName: error.name });
                return { status: 'quota_exceeded', retryAfter };
            }
            logEvent('error', 'email.send.failed', { category, errorName: error.name });
            return { status: 'failed' };
        }

        if (!data?.id) {
            logEvent('error', 'email.send.failed', { category, errorName: 'missing_id' });
            return { status: 'failed' };
        }

        logEvent('info', 'email.send.sent', { category, resendId: data.id });
        return { status: 'sent', id: data.id };
    } catch (error) {
        logEvent('error', 'email.send.failed', signal.aborted ? { category, errorName: 'timeout' } : { category, ...errorFields(error) });
        return { status: 'failed' };
    } finally {
        clearTimeout(timer);
    }
}
