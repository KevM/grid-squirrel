import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), listPasskeySummaries: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/accounts/passkey-repo', () => ({ listPasskeySummaries: mocks.listPasskeySummaries }));

import { GET } from './route';

function get(host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/account/passkeys', { headers: { host } });
}

describe('GET /api/account/passkeys', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
        mocks.listPasskeySummaries.mockResolvedValue([]);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await GET(get('beta.example.com'))).status).toBe(404);
        expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await GET(get())).status).toBe(404);
    });

    it('returns 404 when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect((await GET(get())).status).toBe(404);
    });

    it('requires a session', async () => {
        mocks.getCurrentUser.mockResolvedValue(null);
        expect((await GET(get())).status).toBe(401);
    });

    it('lists id and dates only', async () => {
        const createdAt = new Date('2026-12-01T00:00:00Z');
        mocks.listPasskeySummaries.mockResolvedValue([{ id: 'p1', createdAt, lastUsedAt: null }]);

        const response = await GET(get());

        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ passkeys: [{ id: 'p1', createdAt: createdAt.toISOString(), lastUsedAt: null }] });
        expect(mocks.listPasskeySummaries).toHaveBeenCalledWith('u1');
    });
});
