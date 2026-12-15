import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { POST } from './route';

function post(headers: Record<string, string> = {}): NextRequest {
    return new NextRequest('https://app.example.com/api/account/passkey-offer-seen', {
        method: 'POST',
        headers: { host: 'app.example.com', ...headers },
    });
}

describe('POST /api/account/passkey-offer-seen', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('sets the cookie for 365 days', async () => {
        const response = await POST(post());
        expect(response.status).toBe(204);
        const cookie = response.cookies.get('passkey_offer_seen');
        expect(cookie?.value).toBe('1');
        expect(cookie?.maxAge).toBe(365 * 24 * 60 * 60);
        expect(cookie?.path).toBe('/');
        expect(cookie?.sameSite).toBe('lax');
    });

    it('is 404 where passkeys are unavailable', async () => {
        expect((await POST(post({ host: 'beta.example.com' }))).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        const response = await POST(post({ origin: 'https://evil.example.net' }));
        expect(response.status).toBe(403);
        expect(response.cookies.get('passkey_offer_seen')).toBeUndefined();
    });
});
