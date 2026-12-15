import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    getCurrentSession: vi.fn(),
    checkAuthRateLimit: vi.fn(),
    consumeEmailChallenge: vi.fn(),
    confirmEmailForAccount: vi.fn(),
    sendEmail: vi.fn(),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock('@/lib/auth-rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/auth-rate-limit')>()),
    checkAuthRateLimit: mocks.checkAuthRateLimit,
}));
vi.mock('@/lib/accounts/email-challenge-repo', () => ({ consumeEmailChallenge: mocks.consumeEmailChallenge }));
vi.mock('@/lib/accounts/account-for-email', () => ({ confirmEmailForAccount: mocks.confirmEmailForAccount }));
vi.mock('@/lib/email/send-email', () => ({ sendEmail: mocks.sendEmail }));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import { SUPPORT_EMAIL } from '@/lib/brand';
import { POST } from './route';

const NEW_ADDRESS = 'new@example.com';
const OLD_ADDRESS = 'old@example.com';
const ID = '11111111-2222-4333-8444-555555555555';

function post(body: unknown): NextRequest {
    return new NextRequest('https://app.example.com/api/account/email/verify', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-real-ip': '203.0.113.9' },
        body: JSON.stringify(body),
    });
}

describe('POST /api/account/email/verify', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com');
        mocks.getCurrentSession.mockResolvedValue({ id: 'u1', sessionVersion: 4 });
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: true, purpose: 'email_change', email: NEW_ADDRESS, userId: 'u1' });
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: true, previousEmail: OLD_ADDRESS });
        mocks.sendEmail.mockResolvedValue({ status: 'sent', id: 'e1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('fails before writes when the production email origin is missing', async () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(503);
        expect(await response.json()).toEqual({ error: 'temporarily_unavailable' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
        expect(mocks.confirmEmailForAccount).not.toHaveBeenCalled();
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it('returns 404 when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect((await POST(post({ challengeId: ID, code: '123456' }))).status).toBe(404);
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('refuses a cross-origin request before consuming anything', async () => {
        const request = new NextRequest('https://app.example.com/api/account/email/verify', {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: 'https://evil.example.net' },
            body: JSON.stringify({ challengeId: ID, code: '123456' }),
        });
        expect((await POST(request)).status).toBe(403);
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('answers with a safe callback as next', async () => {
        const response = await POST(post({ challengeId: ID, code: '123456', callback: '/site/abc' }));
        expect(await response.json()).toEqual({ next: '/site/abc' });
    });

    it('ignores an off-site callback', async () => {
        const response = await POST(post({ challengeId: ID, code: '123456', callback: '//evil.example.com' }));
        expect(await response.json()).toEqual({ next: '/account' });
    });

    it('uses the saved callback cookie when the body has none (the emailed link), then clears it', async () => {
        const request = post({ challengeId: ID, token: 'tok' });
        request.cookies.set('email_change_callback', '/oauth/authorize?client_id=x');
        const response = await POST(request);
        expect(await response.json()).toEqual({ next: '/oauth/authorize?client_id=x' });
        expect(response.cookies.get('email_change_callback')).toMatchObject({ value: '', maxAge: 0 });
    });

    it('prefers the body callback over the saved cookie and ignores an off-site cookie', async () => {
        const withBoth = post({ challengeId: ID, code: '123456', callback: '/site/abc' });
        withBoth.cookies.set('email_change_callback', '/site/old');
        expect(await (await POST(withBoth)).json()).toEqual({ next: '/site/abc' });

        const offSite = post({ challengeId: ID, code: '123456' });
        offSite.cookies.set('email_change_callback', '//evil.example.com');
        expect(await (await POST(offSite)).json()).toEqual({ next: '/account' });
    });

    it('needs a session and consumes nothing without one', async () => {
        mocks.getCurrentSession.mockResolvedValue(null);
        expect((await POST(post({ challengeId: ID, code: '123456' }))).status).toBe(401);
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('confirming a change replaces User.email and answers with next', async () => {
        const response = await POST(post({ challengeId: ID, code: '123 456' }));
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ next: '/account' });
        expect(mocks.consumeEmailChallenge).toHaveBeenCalledWith(ID, { kind: 'code', secret: '123456' }, 'email_change', 'u1');
        expect(mocks.confirmEmailForAccount).toHaveBeenCalledWith('u1', NEW_ADDRESS, 4);
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.email.changed', expect.objectContaining({ hadPrevious: true }));
    });

    it('the old confirmed address gets the notice', async () => {
        await POST(post({ challengeId: ID, token: 'abc' }));
        expect(mocks.consumeEmailChallenge).toHaveBeenCalledWith(ID, { kind: 'link', secret: 'abc' }, 'email_change', 'u1');
        expect(mocks.sendEmail).toHaveBeenCalledTimes(1);
        const message = mocks.sendEmail.mock.calls[0][0];
        expect(message.to).toBe(OLD_ADDRESS);
        expect(message.category).toBe('email_change');
        for (const body of [message.text, message.html]) {
            expect(body).not.toContain(NEW_ADDRESS);
            const addresses = (body as string).match(/[\w.+-]+@[\w-]+\.[\w.-]+/g) ?? [];
            expect(addresses.every(address => address === SUPPORT_EMAIL)).toBe(true);
        }
    });

    it('a first confirmation sends no notice', async () => {
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: true, previousEmail: null });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(200);
        expect(mocks.sendEmail).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.email.changed', expect.objectContaining({ hadPrevious: false }));
    });

    it('confirming the same address again sends no notice', async () => {
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: true, previousEmail: 'New@Example.com' });
        expect((await POST(post({ challengeId: ID, code: '123456' }))).status).toBe(200);
        expect(mocks.sendEmail).not.toHaveBeenCalled();
    });

    it('a failed notice does not fail the change', async () => {
        mocks.sendEmail.mockRejectedValue(new Error('boom'));
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(200);
        expect(JSON.stringify(mocks.logEvent.mock.calls)).toContain('auth.email.change-notice-failed');
    });

    it('a challenge started by another account is refused', async () => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: true, purpose: 'email_change', email: NEW_ADDRESS, userId: 'u2' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'expired' });
        expect(mocks.confirmEmailForAccount).not.toHaveBeenCalled();
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        expect(logged).toContain('wrong_account');
        for (const secret of [NEW_ADDRESS, OLD_ADDRESS, 'example.com', '123456']) expect(logged).not.toContain(secret);
    });

    it('an address confirmed on another account returns email_in_use', async () => {
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: false, reason: 'email_in_use' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'email_in_use' });
        expect(mocks.sendEmail).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'auth.email.change-failed', expect.objectContaining({ reason: 'email_in_use' }));
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        for (const secret of [NEW_ADDRESS, OLD_ADDRESS, 'example.com', '123456']) expect(logged).not.toContain(secret);
    });

    it("another account's Tesla email returns tesla_email_of_other_account", async () => {
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: false, reason: 'tesla_email_of_other_account' });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'tesla_email_of_other_account' });
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'auth.email.change-failed', expect.objectContaining({ reason: 'tesla_email_of_other_account' }));
    });

    it('a fold is logged on the change event', async () => {
        mocks.confirmEmailForAccount.mockResolvedValue({ ok: true, previousEmail: null, folded: true });
        expect((await POST(post({ challengeId: ID, code: '123456' }))).status).toBe(200);
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.email.changed', expect.objectContaining({ folded: true }));
    });

    it('a deleted account reads as expired, not a 500', async () => {
        mocks.confirmEmailForAccount.mockRejectedValue(new Error('account not found'));
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'expired' });
    });

    it('maps unknown to expired and a wrong code to bad_secret', async () => {
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason: 'unknown' });
        expect(await (await POST(post({ challengeId: ID, code: '123456' }))).json()).toEqual({ error: 'expired' });
        mocks.consumeEmailChallenge.mockResolvedValue({ ok: false, reason: 'bad_secret' });
        expect(await (await POST(post({ challengeId: ID, code: '000000' }))).json()).toEqual({ error: 'bad_secret' });
    });

    it('returns 429 when the verify limit is hit, before consuming', async () => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 60 });
        const response = await POST(post({ challengeId: ID, code: '123456' }));
        expect(response.status).toBe(429);
        expect(await response.json()).toMatchObject({ error: 'retry_later', reason: 'rate_limited' });
        expect(mocks.consumeEmailChallenge).not.toHaveBeenCalled();
    });

    it('returns 400 invalid for a body with no proof', async () => {
        const response = await POST(post({ challengeId: ID }));
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'invalid' });
    });

    it('no logged field contains an address or the code', async () => {
        await POST(post({ challengeId: ID, code: '987654' }));
        const logged = JSON.stringify(mocks.logEvent.mock.calls);
        for (const secret of [NEW_ADDRESS, OLD_ADDRESS, 'example.com', '987654', '203.0.113.9']) expect(logged).not.toContain(secret);
    });
});
