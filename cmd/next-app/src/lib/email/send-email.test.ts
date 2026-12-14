import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    send: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('resend', () => ({
    Resend: vi.fn(function () {
        return { emails: { send: mocks.send } };
    }),
}));
vi.mock('../observability', () => ({
    logEvent: mocks.logEvent,
    errorFields: (error: unknown) => ({
        errorName: error instanceof Error ? error.name : typeof error,
    }),
}));

import { EMAIL_FROM, EMAIL_REPLY_TO } from './email-config';
import { quotaRetryAfter, sendEmail, type OutgoingEmail } from './send-email';

const message: OutgoingEmail = {
    to: 'tester@example.com',
    subject: 'Your sign-in code',
    text: 'Code 123456',
    html: '<p>Code 123456</p>',
    category: 'sign_in',
};

const now = new Date('2026-12-14T12:00:00Z');

describe('sendEmail', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('RESEND_API_KEY', 're_test');
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('EMAIL_ALLOWLIST', '');
        mocks.send.mockResolvedValue({ data: { id: 'em_1' }, error: null });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('sends from the Grid Squirrel sender with reply-to, text, html and a category tag', async () => {
        const result = await sendEmail(message, now);

        expect(mocks.send).toHaveBeenCalledTimes(1);
        expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({
            from: EMAIL_FROM,
            replyTo: EMAIL_REPLY_TO,
            to: 'tester@example.com',
            subject: 'Your sign-in code',
            text: 'Code 123456',
            html: '<p>Code 123456</p>',
            tags: [{ name: 'category', value: 'sign_in' }],
        }));
        expect(result).toEqual({ status: 'sent', id: 'em_1' });
    });

    it('trims and lowercases the recipient', async () => {
        await sendEmail({ ...message, to: ' Tester@Example.com ' }, now);

        expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'tester@example.com' }));
    });

    it('passes idempotencyKey as the second argument', async () => {
        await sendEmail({ ...message, idempotencyKey: 'k1' }, now);

        expect(mocks.send.mock.calls[0][1]).toEqual({ idempotencyKey: 'k1' });
    });

    it('passes no second argument when idempotencyKey is absent', async () => {
        await sendEmail(message, now);

        expect(mocks.send.mock.calls[0]).toHaveLength(1);
    });

    it('suppresses a non-allowlisted address outside production', async () => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('EMAIL_ALLOWLIST', 'tester@example.com');

        const result = await sendEmail({ ...message, to: 'someone@example.org' }, now);

        expect(result).toEqual({ status: 'suppressed' });
        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'email.send.suppressed', { category: 'sign_in' });
    });

    it('maps daily_quota_exceeded to the next UTC midnight', async () => {
        mocks.send.mockResolvedValue({ data: null, error: { name: 'daily_quota_exceeded', message: 'x' } });

        const result = await sendEmail(message, new Date('2026-12-14T23:59:59Z'));

        expect(result).toEqual({ status: 'quota_exceeded', retryAfter: new Date('2026-12-15T00:00:00Z') });
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'email.send.quota-exceeded', expect.objectContaining({ category: 'sign_in' }));
    });

    it('maps monthly_quota_exceeded to the first of next UTC month', async () => {
        mocks.send.mockResolvedValue({ data: null, error: { name: 'monthly_quota_exceeded', message: 'x' } });

        const result = await sendEmail(message, new Date('2026-12-31T12:00:00Z'));

        expect(result).toEqual({ status: 'quota_exceeded', retryAfter: new Date('2027-01-01T00:00:00Z') });
    });

    it('treats any other Resend error as failed', async () => {
        mocks.send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'x' } });

        const result = await sendEmail(message, now);

        expect(result).toEqual({ status: 'failed' });
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'validation_error' });
    });

    it('treats a thrown SDK error as failed, not a rejection', async () => {
        mocks.send.mockRejectedValue(new Error('ECONNRESET'));

        await expect(sendEmail(message, now)).resolves.toEqual({ status: 'failed' });
    });

    it('treats a missing RESEND_API_KEY as failed without calling Resend', async () => {
        vi.stubEnv('RESEND_API_KEY', '');

        const result = await sendEmail(message, now);

        expect(result).toEqual({ status: 'failed' });
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.unconfigured', { category: 'sign_in' });
        expect(mocks.send).not.toHaveBeenCalled();
    });
});

describe('quotaRetryAfter', () => {
    it('returns undefined for other errors', () => {
        expect(quotaRetryAfter('rate_limit_exceeded', now)).toBeUndefined();
    });
});
