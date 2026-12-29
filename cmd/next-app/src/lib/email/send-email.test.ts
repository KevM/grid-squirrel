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
import { quotaRetryAfter, SEND_TIMEOUT_MS, sendEmail, type OutgoingEmail } from './send-email';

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
        }), expect.anything());
        expect(result).toEqual({ status: 'sent', id: 'em_1' });
    });

    it('trims and lowercases the recipient', async () => {
        await sendEmail({ ...message, to: ' Tester@Example.com ' }, now);

        expect(mocks.send).toHaveBeenCalledWith(expect.objectContaining({ to: 'tester@example.com' }), expect.anything());
    });

    it('passes idempotencyKey and a timeout signal as the second argument', async () => {
        await sendEmail({ ...message, idempotencyKey: 'k1' }, now);

        const options = mocks.send.mock.calls[0][1];
        expect(options.idempotencyKey).toBe('k1');
        expect(options.signal).toBeInstanceOf(AbortSignal);
    });

    it('passes a timeout signal and no idempotencyKey when it is absent', async () => {
        await sendEmail(message, now);

        const options = mocks.send.mock.calls[0][1];
        expect(options).not.toHaveProperty('idempotencyKey');
        expect(options.signal).toBeInstanceOf(AbortSignal);
    });

    it('aborts a stalled Resend call after SEND_TIMEOUT_MS and reports failed', async () => {
        vi.useFakeTimers();
        try {
            mocks.send.mockImplementation((_payload: unknown, options: { signal: AbortSignal }) =>
                new Promise((_resolve, reject) => {
                    options.signal.addEventListener('abort', () => reject(options.signal.reason));
                }));

            const pending = sendEmail(message, now);
            await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);

            await expect(pending).resolves.toEqual({ status: 'failed' });
            expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'timeout' });
        } finally {
            vi.useRealTimers();
        }
    });

    // The real SDK catches the aborted fetch and returns it as an ordinary `application_error`.
    it('logs timeout when the SDK reports the abort as an application_error', async () => {
        vi.useFakeTimers();
        try {
            mocks.send.mockImplementation((_payload: unknown, options: { signal: AbortSignal }) =>
                new Promise((resolve) => {
                    options.signal.addEventListener('abort', () =>
                        resolve({ data: null, error: { name: 'application_error', message: 'aborted' } }));
                }));

            const pending = sendEmail(message, now);
            await vi.advanceTimersByTimeAsync(SEND_TIMEOUT_MS);

            await expect(pending).resolves.toEqual({ status: 'failed' });
            expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'timeout' });
        } finally {
            vi.useRealTimers();
        }
    });

    it('treats a success response without an id as failed', async () => {
        mocks.send.mockResolvedValue({ data: null, error: null });

        const result = await sendEmail(message, now);

        expect(result).toEqual({ status: 'failed' });
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'missing_id' });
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

    // Defense in depth: the SDK sends JSON, but no header field should ever carry a line break.
    it.each([
        ['to', { to: 'tester@example.com\r\nBcc: x@example.com' }],
        ['subject', { subject: 'Hi\nBcc: x@example.com' }],
    ])('refuses a line break in %s without calling Resend', async (field, override) => {
        const result = await sendEmail({ ...message, ...override }, now);

        expect(result).toEqual({ status: 'failed' });
        expect(mocks.send).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'invalid_header', field });
    });

    it('treats a missing RESEND_API_KEY as failed without calling Resend', async () => {
        vi.stubEnv('RESEND_API_KEY', '');

        const result = await sendEmail(message, now);

        expect(result).toEqual({ status: 'failed' });
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.unconfigured', { category: 'sign_in' });
        expect(mocks.send).not.toHaveBeenCalled();
    });
});

describe('sendEmail rate limit retry', () => {
    const rateLimited = { data: null, error: { name: 'rate_limit_exceeded', message: 'x' } };

    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('RESEND_API_KEY', 're_test');
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('EMAIL_ALLOWLIST', '');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('retries once on rate_limit_exceeded after the injected wait and returns sent when the retry succeeds', async () => {
        const sleep = vi.fn(async () => {});
        mocks.send
            .mockResolvedValueOnce(rateLimited)
            .mockResolvedValueOnce({ data: { id: 'em_2' }, error: null });

        const result = await sendEmail(message, now, sleep);

        expect(mocks.send).toHaveBeenCalledTimes(2);
        expect(sleep).toHaveBeenCalledTimes(1);
        expect(sleep).toHaveBeenCalledWith(1100);
        expect(result).toEqual({ status: 'sent', id: 'em_2' });
    });

    it('returns failed after one retry when the retry is also rate limited', async () => {
        const sleep = vi.fn(async () => {});
        mocks.send.mockResolvedValue(rateLimited);

        const result = await sendEmail(message, now, sleep);

        expect(mocks.send).toHaveBeenCalledTimes(2);
        expect(result).toEqual({ status: 'failed' });
        expect(mocks.logEvent).toHaveBeenCalledWith('error', 'email.send.failed', { category: 'sign_in', errorName: 'rate_limit_exceeded' });
    });

    it('does not wait or retry for other errors', async () => {
        const sleep = vi.fn(async () => {});
        mocks.send.mockResolvedValue({ data: null, error: { name: 'validation_error', message: 'x' } });

        await sendEmail(message, now, sleep);

        expect(mocks.send).toHaveBeenCalledTimes(1);
        expect(sleep).not.toHaveBeenCalled();
    });
});

describe('quotaRetryAfter', () => {
    it('returns undefined for other errors', () => {
        expect(quotaRetryAfter('rate_limit_exceeded', now)).toBeUndefined();
    });
});

describe('announcement test emails', () => {
    it('sends the five simulated templates with inline banners through the test category', async () => {
        const { buildTestNotice } = await import('./announcements/test-notice');
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('EMAIL_ALLOWLIST', message.to);
        vi.stubEnv('RESEND_API_KEY', 're_test');
        mocks.send.mockResolvedValue({ data: { id: 'em_test' }, error: null });
        try {
            for (const kind of ['site_announcement', 'home_admin', 'home_invitation', 'maintenance', 'service_restored']) {
                const test = buildTestNotice(kind, message.to);
                expect(test.subject).toMatch(/^\[TEST\] /);
                expect(test.text).toContain('simulated details');
                expect(test.html).toContain('simulated details');
                expect(test.html).toContain('src="cid:frankie"');
                expect(test.inlineImage?.content.length).toBeGreaterThan(0);
                await sendEmail(test);
                expect(mocks.send).toHaveBeenLastCalledWith(expect.objectContaining({
                    to: message.to,
                    attachments: [test.inlineImage],
                    tags: [{ name: 'category', value: 'test' }],
                }), expect.anything());
            }
            for (const name of ['legacy-trmnl', 'legacy-other']) {
                const test = buildTestNotice(name, message.to);
                expect(test.subject).toMatch(/^\[TEST\] PWUsage: /);
                expect(test.text).toContain('Test email. Links open the live site.');
                expect(test.html).toContain('src="cid:frankie"');
                expect(test.html).toContain('href="https://gridsquirrel.app/');
                expect(test.html + test.text).not.toContain('{{{');
                expect(test.inlineImage?.content.length).toBeGreaterThan(0);
            }
            expect(() => buildTestNotice('../README', message.to)).toThrow();
            expect(() => buildTestNotice('maintenance', 'a@example.org,b@example.org')).toThrow();
            expect(() => buildTestNotice('unknown', message.to)).toThrow();
        } finally {
            vi.unstubAllEnvs();
        }
    });
});
