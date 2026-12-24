import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ checkAuthRateLimit: vi.fn(), finishAuthentication: vi.fn() }));
vi.mock('@/lib/auth-rate-limit', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/auth-rate-limit')>()),
    checkAuthRateLimit: mocks.checkAuthRateLimit,
}));
vi.mock('@/lib/accounts/passkey-service', () => ({ finishAuthentication: mocks.finishAuthentication }));

import { POST } from './route';

function post(body: unknown = { id: 'cred-1' }, headers: Record<string, string> = {}, host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/auth/passkey/verify', {
        method: 'POST',
        headers: { host, cookie: 'webauthn_challenge=c1', 'content-type': 'application/json', ...headers },
        body: typeof body === 'string' ? body : JSON.stringify(body),
    });
}

describe('POST /api/auth/passkey/verify', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: true });
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.finishAuthentication.mockResolvedValue({ status: 'ok', userId: 'u1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it.each([['rate_limited', 429], ['unavailable', 503]] as const)('blocks %s before processing the ceremony', async (reason, status) => {
        mocks.checkAuthRateLimit.mockResolvedValue({ allowed: false, reason, retryAfterSeconds: 120 });
        const response = await POST(post(undefined, { 'x-real-ip': '203.0.113.9' }));
        expect(mocks.checkAuthRateLimit).toHaveBeenCalledWith('passkey_verify_per_ip', '203.0.113.9');
        expect(response.status).toBe(status);
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('rejects a missing challenge before touching the database', async () => {
        const response = await POST(post(undefined, { cookie: '' }));
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
        expect(mocks.checkAuthRateLimit).not.toHaveBeenCalled();
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await POST(post(undefined, {}, 'beta.example.com'))).status).toBe(404);
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await POST(post())).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        expect((await POST(post(undefined, { origin: 'https://evil.example.net' }))).status).toBe(403);
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('answers 400 passkey_failed for a body that is not an answer', async () => {
        const response = await POST(post('[]'));

        expect(response.cookies.has('passkey_known')).toBe(false);
        expect(response.cookies.has('passkey_preferred')).toBe(false);
        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('verifies and clears only the automatic challenge when autofill is pending', async () => {
        const response = await POST(post(undefined, {
            'x-passkey-auto': '1', cookie: 'webauthn_auto_challenge=auto1; webauthn_challenge=conditional',
        }));
        expect(mocks.finishAuthentication).toHaveBeenCalledWith(expect.objectContaining({ challengeId: 'auto1' }));
        expect(response.cookies.get('webauthn_auto_challenge')?.maxAge).toBe(0);
        expect(response.cookies.has('webauthn_challenge')).toBe(false);
    });

    it('verifies only the selected autofill tab and leaves its sibling intact', async () => {
        const response = await POST(post(undefined, {
            'x-passkey-autofill': '1', cookie: 'webauthn_autofill_0=first; webauthn_autofill_1=second',
        }));
        expect(mocks.finishAuthentication).toHaveBeenCalledWith(expect.objectContaining({ challengeId: 'second' }));
        expect(response.cookies.get('webauthn_autofill_1')?.maxAge).toBe(0);
        expect(response.cookies.has('webauthn_autofill_0')).toBe(false);
    });

    it('success returns the next page and clears the challenge cookie', async () => {
        const response = await POST(post());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ next: '/account' });
        expect(mocks.finishAuthentication).toHaveBeenCalledWith(expect.objectContaining({ challengeId: 'c1', response: { id: 'cred-1' } }));
        expect(response.cookies.get('passkey_known')).toMatchObject({
            value: 'true', httpOnly: true, maxAge: 31536000, path: '/', sameSite: 'lax', secure: true,
        });
        const hint = response.cookies.get('passkey_preferred');
        expect(hint).toMatchObject({ value: 'true', maxAge: 31536000, path: '/', sameSite: 'lax', secure: true });
        expect(hint?.domain).toBeUndefined();
        expect(hint?.httpOnly).toBeFalsy();
        expect(response.cookies.get('webauthn_challenge')?.maxAge).toBe(0);
    });

    it('answers 400 passkey_failed for every failure', async () => {
        mocks.finishAuthentication.mockResolvedValue({ status: 'failed' });

        const response = await POST(post());

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
    });
});
