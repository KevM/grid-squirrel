import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), beginRegistration: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/accounts/passkey-service', () => ({ beginRegistration: mocks.beginRegistration }));

import { POST } from './route';

function post(headers: Record<string, string> = {}, host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/account/passkeys/registration-options', { method: 'POST', headers: { host, ...headers } });
}

describe('POST /api/account/passkeys/registration-options', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
        mocks.beginRegistration.mockResolvedValue({ status: 'ok', options: { challenge: 'abc' }, challengeId: 'c1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await POST(post({}, 'beta.example.com'))).status).toBe(404);
        expect(mocks.beginRegistration).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await POST(post())).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        expect((await POST(post({ origin: 'https://evil.example.net' }))).status).toBe(403);
    });

    it('requires a session', async () => {
        mocks.getCurrentUser.mockResolvedValue(null);
        expect((await POST(post())).status).toBe(401);
    });

    it('registration requires a confirmed email', async () => {
        mocks.beginRegistration.mockResolvedValue({ status: 'no_confirmed_email' });

        const response = await POST(post());

        expect(response.status).toBe(400);
        expect(await response.json()).toEqual({ error: 'no_confirmed_email' });
        expect(response.cookies.get('webauthn_challenge')).toBeUndefined();
    });

    it('returns the options and sets the challenge cookie for five minutes', async () => {
        const response = await POST(post());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ challenge: 'abc' });
        const cookie = response.cookies.get('webauthn_challenge');
        expect(cookie).toMatchObject({ value: 'c1', httpOnly: true, maxAge: 300 });
    });
});
