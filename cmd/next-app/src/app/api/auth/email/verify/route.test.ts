import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    checkAuthRateLimit: vi.fn(),
    consumeEmailChallenge: vi.fn(),
    accountForConfirmedEmail: vi.fn(),
    issueWebSession: vi.fn(),
    isActive: vi.fn(),
    logEvent: vi.fn(),
    listPasskeySummaries: vi.fn(),
}));

vi.mock('@/lib/auth-rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/auth-rate-limit')>()),
    checkAuthRateLimit: mocks.checkAuthRateLimit,
}));
vi.mock('@/lib/accounts/email-challenge-repo', () => ({ consumeEmailChallenge: mocks.consumeEmailChallenge }));
vi.mock('@/lib/accounts/passkey-repo', () => ({ listPasskeySummaries: mocks.listPasskeySummaries }));
vi.mock('@/lib/accounts/account-for-email', () => ({ accountForConfirmedEmail: mocks.accountForConfirmedEmail }));
vi.mock('@/lib/web-session', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/web-session')>()),
    issueWebSession: mocks.issueWebSession,
}));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { isActive = mocks.isActive; } }));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import { POST } from './route';

const ADDRESS = 'person@example.com';
const ID = '11111111-2222-4333-8444-555555555555';

function post(body: unknown, cookie?: string, host?: string): NextRequest {
    return new NextRequest('https://app.example.com/api/auth/email/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9', ...(cookie ? { cookie } : {}), ...(host ? { host } : {}) },
        body: JSON.stringify(body),
    });
}

describe('POST /api/auth/email/verify', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: true, purpose: 'sign_in', email: ADDRESS, userId: null });
        mocks.accountForConfirmedEmail.mockResolvedValue({ userId: 'u1', match: 'confirmed_email' });
        mocks.issueWebSession.mockResolvedValue(true);
        mocks.isActive.mockResolvedValue(true);
        mocks.listPasskeySummaries.mockResolvedValue([]);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect((await POST(post({ challengeId: ID, code: '123456' }))).status).toBe(404);
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
    });

    it('clears the callback and rejects a session revoked during sign-in', async () => {
        mocks.issueWebSession.mockResolvedValueOnce(false);
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
    });

    it('verify with the right code sets site_auth and returns the saved callback', async () => {
        const response = await POST(post({ challengeId: ID, code: '123 456' }, 'email_callback=%2Fdashboard'));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ next: '/dashboard', offerPasskey: false });
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('verify_per_ip', '203.0.113.9');
        expect(mocks.consumeEmailChallenge).toHaveBeenCalledWith(ID, { kind: 'code', secret: '123456' }, 'sign_in');
        expect(mocks.accountForConfirmedEmail).toHaveBeenCalledWith(ADDRESS);
        expect(mocks.issueWebSession).toHaveBeenCalledWith('u1', expect.any(Request), 'email');
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
    });

    it('defaults next to /account and verifies a link token', async () => {
        const response = await POST(post({ challengeId: ID, token: 'abc' }));
        expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
        expect(mocks.consumeEmailChallenge).toHaveBeenCalledWith(ID, { kind: 'link', secret: 'abc' }, 'sign_in');
    });

    it('ignores an unsafe callback cookie', async () => {
        const response = await POST(post({ challengeId: ID, code: '123456' }, 'email_callback=%2F%2Fevil.example'));
        expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
    });

    it('verify with a wrong code returns bad_secret and sets no cookie', async () => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason: 'bad_secret' });
        const response = await POST(post({ challengeId: ID, code: '000000' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'bad_secret' });
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('maps unknown to expired', async () => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason: 'unknown' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(await response.json()).toEqual({ error: 'expired' });
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
        expect(JSON.stringify(mocks.logEvent.mock.calls)).toContain('unknown');
    });

    it('does not issue a session when the database blocks account creation', async () => {
        mocks.accountForConfirmedEmail.mockRejectedValueOnce({ code: 'GS001' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(503);
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
    });

    it('verify refuses an email_change challenge', async () => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: true, purpose: 'email_change', email: ADDRESS, userId: 'u1' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'expired' });
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
    });

    it('returns 403 for a cross-origin POST before any other work', async () => {
        const request = new NextRequest('https://app.example.com/api/auth/email/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://evil.example', 'x-real-ip': '203.0.113.9' },
            body: JSON.stringify({ challengeId: ID, code: '123456' }),
        });
        const response = await POST(request);
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'forbidden' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it.each(['expired', 'too_many_attempts', 'used', 'unknown'])('clears the callback cookie when the challenge is %s', async (reason) => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason });
        const response = await POST(post({ challengeId: ID, code: '123456' }, 'email_callback=%2Fdashboard'));
        expect(response.status).toBe(400);
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
    });

    it('refuses an inactive Tesla match even if the account is reactivated later', async () => {
        mocks.accountForConfirmedEmail.mockResolvedValue({ userId: 'u-inactive', match: 'inactive' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'expired' });
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
        expect(mocks.isActive).not.toHaveBeenCalled();
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(JSON.stringify(mocks.logEvent.mock.calls)).toContain('inactive_account');
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain(ADDRESS);
    });

    it('refuses an inactive or missing account', async () => {
        mocks.isActive.mockResolvedValue(false);
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'expired' });
        expect(response.cookies.get('email_callback')?.maxAge).toBe(0);
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
    });

    it('returns 429 when the verify limit is hit, before reading the body', async () => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 60 });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(429);
        expect(await response.json()).toMatchObject({ error: 'retry_later', reason: 'rate_limited' });
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('returns 503 when the limiter is unavailable', async () => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
    });

    it.each([
        { challengeId: ID },
        { challengeId: ID, code: '1'.repeat(17) },
        { challengeId: ID, token: 'x'.repeat(65) },
        { challengeId: 5, code: '123456' },
        { code: '123456' },
    ])('returns 400 invalid for %j before any database call', async (body) => {
        const response = await POST(post(body));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid' });
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('no logged field contains the address or the code', async () => {
        await POST(post({ challengeId: ID, code: '987654' }));
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason: 'bad_secret' });
        await POST(post({ challengeId: ID, code: '987654' }));
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        for (const secret of [ADDRESS, 'person', '987654', '203.0.113.9']) expect(logged).not.toContain(secret);
        expect(logged).toContain('auth.email.verified');
        expect(logged).toContain('auth.email.verify-failed');
    });

    describe('passkey offer', () => {
        beforeEach(() => vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com'));

        it('sends a first-time device to the offer, carrying the callback', async () => {
            const response = await POST(post({ challengeId: ID, code: '123456' }, 'email_callback=%2Fsite%2F1%3Fa%3Db', 'app.example.com'));
            expect(await response.json()).toEqual({ next: '/account/passkey-offer?next=' + encodeURIComponent('/site/1?a=b'), offerPasskey: true });
            expect(mocks.listPasskeySummaries).toHaveBeenCalledWith('u1');
        });

        it('defaults the offer next to /account', async () => {
            const response = await POST(post({ challengeId: ID, code: '123456' }, undefined, 'app.example.com'));
            expect(await response.json()).toEqual({ next: '/account/passkey-offer?next=%2Faccount', offerPasskey: true });
        });

        it('goes straight to next on a second visit', async () => {
            const response = await POST(post({ challengeId: ID, code: '123456' }, 'passkey_offer_seen=1', 'app.example.com'));
            expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
            expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
        });

        it('goes straight to next when the account already has a passkey', async () => {
            mocks.listPasskeySummaries.mockResolvedValue([{ id: 'p', createdAt: new Date(), lastUsedAt: null }]);
            const response = await POST(post({ challengeId: ID, code: '123456' }, undefined, 'app.example.com'));
            expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
        });

        it('makes no offer on a host without passkeys', async () => {
            const response = await POST(post({ challengeId: ID, code: '123456' }, undefined, 'beta.example.com'));
            expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
            expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
        });

        it('still signs in when the passkey lookup fails', async () => {
            mocks.listPasskeySummaries.mockRejectedValue(new Error('db'));
            const response = await POST(post({ challengeId: ID, code: '123456' }, undefined, 'app.example.com'));
            expect(response.status).toBe(200);
            expect(await response.json()).toEqual({ next: '/account', offerPasskey: false });
        });
    });
});
