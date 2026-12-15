import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ finishAuthentication: vi.fn() }));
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
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.finishAuthentication.mockResolvedValue({ status: 'ok', userId: 'u1' });
    });
    afterEach(() => vi.unstubAllEnvs());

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

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
        expect(mocks.finishAuthentication).not.toHaveBeenCalled();
    });

    it('success returns the next page and clears the challenge cookie', async () => {
        const response = await POST(post());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ next: '/account' });
        expect(mocks.finishAuthentication).toHaveBeenCalledWith(expect.objectContaining({ challengeId: 'c1', response: { id: 'cred-1' } }));
        expect(response.cookies.get('webauthn_challenge')?.maxAge).toBe(0);
    });

    it('answers 400 passkey_failed for every failure', async () => {
        mocks.finishAuthentication.mockResolvedValue({ status: 'failed' });

        const response = await POST(post());

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'passkey_failed' });
    });
});
