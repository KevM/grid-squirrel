import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ checkAuthRateLimit: vi.fn(), getCurrentSession: vi.fn(), finishRegistration: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock('@/lib/auth-rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/auth-rate-limit')>()),
    checkAuthRateLimit: mocks.checkAuthRateLimit,
}));
vi.mock('@/lib/accounts/passkey-service', () => ({ finishRegistration: mocks.finishRegistration }));

import { POST } from './route';

function post(body: unknown = { id: 'cred-1' }, headers: Record<string, string> = {}, host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/account/passkeys/registration', {
        method: 'POST',
        headers: { host, cookie: 'webauthn_challenge=c1', 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    });
}

describe('POST /api/account/passkeys/registration', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getCurrentSession.mockResolvedValue({ id: 'u1', sessionVersion: 4 });
        mocks.finishRegistration.mockResolvedValue({ status: 'ok', passkey: { id: 'cred-1', createdAt: new Date('2026-12-01T00:00:00Z') } });
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([['rate_limited', 429], ['unavailable', 503]] as const)('blocks %s before processing the ceremony', async (reason, status) => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason, retryAfterSeconds: 120 });
        const response = await POST(post());
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('passkey_registration_per_account', 'u1');
        expect(response.status).toBe(status);
        expect(mocks.finishRegistration).not.toHaveBeenCalled();
    });

    it('returns the account cap without issuing a new challenge', async () => {
        mocks.finishRegistration.mockResolvedValue({ status: 'passkey_limit' });
        const response = await POST(post());
        expect(response.status).toBe(409);
        expect(await response.json()).toEqual({ error: 'passkey_limit' });
    });

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await POST(post(undefined, {}, 'beta.example.com'))).status).toBe(404);
        expect(mocks.finishRegistration).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await POST(post())).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        expect((await POST(post(undefined, { origin: 'https://evil.example.net' }))).status).toBe(403);
        expect(mocks.finishRegistration).not.toHaveBeenCalled();
    });

    it('requires a session', async () => {
        mocks.getCurrentSession.mockResolvedValue(null);
        expect((await POST(post())).status).toBe(401);
    });

    it('answers 400 passkey_failed for a body that is not an answer', async () => {
        const response = await POST(post('not json'));

        expect(response.cookies.has('passkey_known')).toBe(false);
        expect(response.cookies.has('passkey_preferred')).toBe(false);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
        expect(mocks.finishRegistration).not.toHaveBeenCalled();
    });

    it('passes the cookie\'s challenge id and returns the new passkey', async () => {
        const response = await POST(post());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ id: 'cred-1', createdAt: '2026-12-01T00:00:00.000Z' });
        expect(mocks.finishRegistration).toHaveBeenCalledWith({ userId: 'u1', sessionVersion: 4, challengeId: 'c1', response: { id: 'cred-1' } });
        expect(response.cookies.get('passkey_known')).toMatchObject({
            value: 'true', httpOnly: true, maxAge: 31536000, path: '/', sameSite: 'lax', secure: true,
        });
        const hint = response.cookies.get('passkey_preferred');
        expect(hint).toMatchObject({ value: 'true', maxAge: 31536000, path: '/', sameSite: 'lax', secure: true });
        expect(hint?.domain).toBeUndefined();
        expect(hint?.httpOnly).toBeFalsy();
        expect(response.cookies.get('webauthn_challenge')?.maxAge).toBe(0);
    });

    it('answers 400 passkey_failed when verification fails', async () => {
        mocks.finishRegistration.mockResolvedValue({ status: 'failed' });

        const response = await POST(post());

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
    });

    it('registration requires a confirmed email', async () => {
        mocks.finishRegistration.mockResolvedValue({ status: 'no_confirmed_email' });

        const response = await POST(post());

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'no_confirmed_email' });
    });
});
