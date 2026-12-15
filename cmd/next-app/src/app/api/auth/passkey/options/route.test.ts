import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ beginAuthentication: vi.fn() }));
vi.mock('@/lib/accounts/passkey-service', () => ({ beginAuthentication: mocks.beginAuthentication }));

import { POST } from './route';

function post(headers: Record<string, string> = {}, host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/auth/passkey/options', { method: 'POST', headers: { host, ...headers } });
}

describe('POST /api/auth/passkey/options', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.beginAuthentication.mockResolvedValue({ options: { challenge: 'abc' }, challengeId: 'c1' });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await POST(post({}, 'beta.example.com'))).status).toBe(404);
        expect(mocks.beginAuthentication).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await POST(post())).status).toBe(404);
    });

    it('returns 404 when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect((await POST(post())).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        expect((await POST(post({ origin: 'https://evil.example.net' }))).status).toBe(403);
    });

    it('returns the options and sets the challenge cookie for five minutes', async () => {
        const response = await POST(post());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ challenge: 'abc' });
        expect(response.cookies.get('webauthn_challenge')).toMatchObject({ value: 'c1', httpOnly: true, maxAge: 300 });
    });
});
