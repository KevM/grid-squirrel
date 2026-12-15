import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    checkAuthRateLimit: vi.fn(),
    createEmailChallenge: vi.fn(),
    sendEmail: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/auth-rate-limit')>()),
    checkAuthRateLimit: mocks.checkAuthRateLimit,
}));
vi.mock('@/lib/accounts/email-challenge-repo', () => ({ createEmailChallenge: mocks.createEmailChallenge }));
vi.mock('@/lib/email/send-email', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import { POST } from './route';

const ADDRESS = 'person@example.com';
const CODE = '123456';

function post(body: unknown): NextRequest {
    return new NextRequest('https://app.example.com/api/auth/email/start', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9' },
        body: JSON.stringify(body),
    });
}

describe('POST /api/auth/email/start', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        mocks.createEmailChallenge.mockResolvedValue({
            challengeId: 'c1', linkToken: 'tok', code: CODE, expiresAt: new Date(),
        });
        mocks.sendEmail.mockResolvedValue({ status: 'sent', id: 'e1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('fails before writes when the production email origin is missing', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
        const response = await POST(post({ email: ADDRESS }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.createEmailChallenge).not.toHaveBeenCalled();
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it('returns 404 when ACCOUNTS_SIGN_IN is unset', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        const response = await POST(post({ email: ADDRESS }));
        expect(response.status).toBe(404);
        expect(mocks.createEmailChallenge).not.toHaveBeenCalled();
    });

    it('answers the same body for a known and an unknown address', async () => {
        mocks.sendEmail.mockResolvedValueOnce({ status: 'sent', id: 'e1' });
        const known = await POST(post({ email: ADDRESS }));
        mocks.sendEmail.mockResolvedValueOnce({ status: 'suppressed' });
        const unknown = await POST(post({ email: 'other@example.com' }));
        expect(known.status).toBe(200);
        expect(unknown.status).toBe(200);
        expect(await known.json()).toEqual({ challengeId: 'c1' });
        expect(await unknown.json()).toEqual({ challengeId: 'c1' });
    });

    it('returns 403 for a cross-origin POST before any other work', async () => {
        const request = new NextRequest('https://app.example.com/api/auth/email/start', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'x-real-ip': '203.0.113.9' },
            body: JSON.stringify({ email: ADDRESS }),
        });
        const response = await POST(request);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'forbidden' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it('sets only the callback cookie', async () => {
        const response = await POST(post({ email: ADDRESS, callback: '/dashboard' }));
        expect(response.cookies.get('email_challenge')).toBeUndefined();
        expect(response.cookies.get('email_callback')).toMatchObject({ value: '/dashboard', httpOnly: true, maxAge: 900 });
    });

    it.each([undefined, '//evil.example'])('clears an abandoned callback when the new callback is %s', async callback => {
        const request = post({ email: ADDRESS, callback });
        request.cookies.set('email_callback', '/dashboard');
        const response = await POST(request);
        expect(response.cookies.get('email_callback')).toMatchObject({ value: '', maxAge: 0 });
    });

    it("returns 429 with retryAfter when Resend's daily quota is exceeded", async () => {
        mocks.sendEmail.mockResolvedValue({ status: 'quota_exceeded', retryAfter: new Date('2026-01-02T00:00:00Z') });
        const response = await POST(post({ email: ADDRESS }));
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'retry_later', reason: 'quota', retryAfter: '2026-01-02T00:00:00.000Z' });
        expect(response.cookies.get('email_callback')).toBeUndefined();
    });

    it('returns 429 on the sixth request for one address within the hour', async () => {
        let count = 0;
        mocks.checkAuthRateLimit.mockImplementation(async (limit: string) =>
            limit === 'send_per_address' && ++count > 5
                ? { allowed: false, reason: 'rate_limited', retryAfterSeconds: 120 }
                : { allowed: true });
        const statuses: number[] = [];
        for (let i = 0; i < 6; i++) statuses.push((await POST(post({ email: ADDRESS }))).status);
        expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    });

    it('says rate_limited when our own limiter refuses', async () => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 120 });
        const response = await POST(post({ email: ADDRESS }));
        expect(response.status).toBe(429);
        expect(await response.json()).toMatchObject({ error: 'retry_later', reason: 'rate_limited' });
    });

    it('returns 503 when the limiter is unavailable', async () => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        const response = await POST(post({ email: ADDRESS }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
    });

    it.each([
        { email: 'nope' },
        { email: `${'a'.repeat(260)}@example.com` },
        { email: 42 },
        {},
    ])('returns 400 invalid_email for %j without touching the database', async (body) => {
        const response = await POST(post(body));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid_email' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
    });

    it('returns 400 for a body that is not JSON', async () => {
        const request = new NextRequest('https://app.example.com/api/auth/email/start', { method: 'POST', body: 'x' });
        expect((await POST(request)).status).toBe(400);
    });

    it('logs no address, ip, code or token', async () => {
        await POST(post({ email: ADDRESS }));
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        for (const secret of [ADDRESS, 'person', '203.0.113.9', CODE, 'tok']) expect(logged).not.toContain(secret);
    });
});
