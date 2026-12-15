import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    getCurrentUser: vi.fn(),
    startEmailChallenge: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/accounts/email-sign-in-service', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/accounts/email-sign-in-service')>()),
    startEmailChallenge: mocks.startEmailChallenge,
}));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import { POST } from './route';

function post(body: unknown): NextRequest {
    return new NextRequest('https://app.example.com/api/account/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9' },
        body: JSON.stringify(body),
    });
}

describe('POST /api/account/email', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
        mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
        mocks.startEmailChallenge.mockResolvedValue({ status: 'sent', challengeId: 'c1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('fails before writes when the production email origin is missing', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
        const response = await POST(post({ email: 'new@example.com' }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
        expect(mocks.startEmailChallenge).not.toHaveBeenCalled();
    });

    it('returns 404 when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect((await POST(post({ email: 'new@example.com' }))).status).toBe(404);
        expect(mocks.startEmailChallenge).not.toHaveBeenCalled();
    });

    it('refuses a cross-origin request', async () => {
        const request = new NextRequest('https://app.example.com/api/account/email', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://evil.example.net' },
            body: JSON.stringify({ email: 'new@example.com' }),
        });
        expect((await POST(request)).status).toBe(403);
        expect(mocks.startEmailChallenge).not.toHaveBeenCalled();
    });

    it('needs a session', async () => {
        mocks.getCurrentUser.mockResolvedValue(null);
        expect((await POST(post({ email: 'new@example.com' }))).status).toBe(401);
        expect(mocks.startEmailChallenge).not.toHaveBeenCalled();
    });

    it('starts an email_change challenge for the session account', async () => {
        const response = await POST(post({ email: 'new@example.com' }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ challengeId: 'c1' });
        expect(mocks.startEmailChallenge).toHaveBeenCalledWith({
            purpose: 'email_change', email: 'new@example.com', userId: 'u1', ip: '203.0.113.9', appUrl: 'https://app.example.com',
        });
    });

    it.each([
        [{ status: 'invalid_email' }, 400, { error: 'invalid_email' }],
        [{ status: 'unavailable' }, 503, { error: 'temporarily_unavailable' }],
    ])('maps %j to %i', async (result, status, body) => {
        mocks.startEmailChallenge.mockResolvedValue(result);
        const response = await POST(post({ email: 'new@example.com' }));
        expect(response.status).toBe(status);
        expect(await response.json()).toEqual(body);
    });

    it('saves a safe callback in an httpOnly cookie so the emailed link can return to it', async () => {
        const response = await POST(post({ email: 'new@example.com', callback: '/oauth/authorize?client_id=x&state=y' }));
        expect(response.cookies.get('email_change_callback')).toMatchObject({
            value: '/oauth/authorize?client_id=x&state=y', httpOnly: true, maxAge: 900, path: '/', sameSite: 'lax' });
    });

    it('keeps a long /oauth/authorize return path (up to the 3072 characters /login accepts)', async () => {
        const callback = `/oauth/authorize?client_id=${'c'.repeat(600)}&state=${'s'.repeat(2000)}`;
        const response = await POST(post({ email: 'new@example.com', callback }));
        expect(response.cookies.get('email_change_callback')?.value).toBe(callback);

        const tooLong = await POST(post({ email: 'new@example.com', callback: `/x?${'a'.repeat(3072)}` }));
        expect(tooLong.cookies.get('email_change_callback')).toMatchObject({ value: '', maxAge: 0 });
    });

    it.each([undefined, '//evil.example.com'])('clears a saved callback when the new one is %s', async callback => {
        const request = post({ email: 'new@example.com', callback });
        request.cookies.set('email_change_callback', '/site/old');
        const response = await POST(request);
        expect(response.cookies.get('email_change_callback')).toMatchObject({ value: '', maxAge: 0 });
    });

    it('maps retry_later to 429 with retryAfter', async () => {
        const retryAfter = new Date('2026-12-14T18:30:00.000Z');
        mocks.startEmailChallenge.mockResolvedValue({ status: 'retry_later', retryAfter, reason: 'quota' });
        const response = await POST(post({ email: 'new@example.com' }));
        expect(response.status).toBe(429);
        expect(await response.json()).toEqual({ error: 'retry_later', reason: 'quota', retryAfter: retryAfter.toISOString() });
    });

    it('rejects a body without a string email before starting anything', async () => {
        const response = await POST(post({ email: 5 }));
        expect(response.status).toBe(400);
        expect(mocks.startEmailChallenge).not.toHaveBeenCalled();
    });
});
