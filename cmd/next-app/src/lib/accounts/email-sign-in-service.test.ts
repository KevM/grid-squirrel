import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    checkAuthRateLimit: vi.fn(),
    createEmailChallenge: vi.fn(),
    sendEmail: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-rate-limit', () => ({ checkAuthRateLimit: mocks.checkAuthRateLimit }));
vi.mock('./email-challenge-repo', () => ({ createEmailChallenge: mocks.createEmailChallenge }));
vi.mock('@/lib/email/send-email', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/observability', () => ({ logEvent: mocks.logEvent }));

import { startEmailChallenge } from './email-sign-in-service';

const ADDRESS = 'Person@Example.com';
const CODE = '123456';
const base = { purpose: 'sign_in' as const, email: ADDRESS, ip: '203.0.113.9', appUrl: 'https://app.example.com' };

describe('startEmailChallenge', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        mocks.createEmailChallenge.mockResolvedValue({
            challengeId: 'c1', linkToken: 'tok', code: CODE, expiresAt: new Date('2026-01-01T00:15:00Z'),
        });
        mocks.sendEmail.mockResolvedValue({ status: 'sent', id: 'e1' });
    });

    it.each([
        'nope', 'a@b', 'a@@b.com', 'a@.', '', 'a b@example.com', 'a@ex ample.com',
        'a\nb@example.com', 'a\u0000b@example.com', 'a <a@b.com>', 'a,b@b.com',
        'a@b..com', 'a..b@example.com', '.a@example.com', 'a.@example.com',
        'a@-bad.com', 'a@bad-.com', 'a@bad_domain.com', 'é@example.com', 'a@é.com',
        `${'a'.repeat(65)}@b.com`, `a@${'b'.repeat(64)}.com`,
        `${'a'.repeat(64)}@${'b'.repeat(63)}.${'c'.repeat(63)}.${'d'.repeat(62)}`,
    ])('rejects %s as invalid_email before any call', async (email) => {
        expect(await startEmailChallenge({ ...base, email })).toEqual({ status: 'invalid_email' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.createEmailChallenge).not.toHaveBeenCalled();
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it.each(["o'hara+test@sub-domain.example.com", 'a#b@x.co', `${'a'.repeat(64)}@${'b'.repeat(63)}.com`])(
        'accepts a valid mailbox %s', async email => {
            expect(await startEmailChallenge({ ...base, email })).toMatchObject({ status: 'sent' });
        },
    );

    it('sends the link and code and reports sent', async () => {
        const result = await startEmailChallenge(base);
        expect(result).toEqual({ status: 'sent', challengeId: 'c1' });
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('send_per_address', 'person@example.com');
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('send_per_ip', '203.0.113.9');
        const message = mocks.sendEmail.mock.calls[0][0];
        expect(message.category).toBe('sign_in');
        expect(message.text).toContain('https://app.example.com/sign-in/link?c=c1&t=tok');
        expect(message.text).not.toContain('&p=change');
        expect(message.text).toContain('@app.example.com #123456');
    });

    it('checks the per-IP limit before the per-address limit', async () => {
        await startEmailChallenge(base);
        expect(mocks.checkAuthRateLimit.mock.calls.map(call => call[0])).toEqual(['send_per_ip', 'send_per_address']);
    });

    it('does not spend the address budget when the IP is over its limit', async () => {
        mocks.checkAuthRateLimit.mockResolvedValueOnce({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 60 });
        expect(await startEmailChallenge(base)).toMatchObject({ status: 'retry_later' });
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledTimes(1);
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('send_per_ip', '203.0.113.9');
    });

    it('appends &p=change to the link for an email change', async () => {
        await startEmailChallenge({ ...base, purpose: 'email_change', userId: 'u1' });
        expect(mocks.createEmailChallenge).toHaveBeenCalledWith({ purpose: 'email_change', email: ADDRESS, userId: 'u1' });
        const message = mocks.sendEmail.mock.calls[0][0];
        expect(message.category).toBe('email_change');
        expect(message.text).toContain('/sign-in/link?c=c1&t=tok&p=change');
    });

    it('maps a rate limit to retry_later without creating a challenge', async () => {
        mocks.checkAuthRateLimit.mockResolvedValueOnce({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 60 });
        const before = Date.now();
        const result = await startEmailChallenge(base);
        expect(result.status).toBe('retry_later');
        if (result.status === 'retry_later') {
            expect(result.retryAfter.getTime()).toBeGreaterThanOrEqual(before + 60_000);
            expect(result.reason).toBe('rate_limited');
        }
        expect(mocks.createEmailChallenge).not.toHaveBeenCalled();
    });

    it('reports unavailable when the limiter fails closed', async () => {
        mocks.checkAuthRateLimit.mockResolvedValueOnce({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        expect(await startEmailChallenge(base)).toEqual({ status: 'unavailable' });
        expect(mocks.createEmailChallenge).not.toHaveBeenCalled();
    });

    it('maps a quota error to retry_later with its time', async () => {
        const retryAfter = new Date('2026-01-02T00:00:00Z');
        mocks.sendEmail.mockResolvedValue({ status: 'quota_exceeded', retryAfter });
        expect(await startEmailChallenge(base)).toEqual({ status: 'retry_later', retryAfter, reason: 'quota' });
    });

    it.each(['suppressed', 'failed'])('still reports sent when the email is %s', async (status) => {
        mocks.sendEmail.mockResolvedValue({ status });
        expect(await startEmailChallenge(base)).toEqual({ status: 'sent', challengeId: 'c1' });
    });

    it('logs no address, ip, code or token', async () => {
        await startEmailChallenge(base);
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        for (const secret of ['example.com', 'person', '203.0.113.9', CODE, 'tok']) expect(logged).not.toContain(secret);
    });
});
