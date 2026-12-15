import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({ getCurrentUser: vi.fn(), deletePasskey: vi.fn(), logEvent: vi.fn() }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/accounts/passkey-repo', () => ({ deletePasskey: mocks.deletePasskey }));
vi.mock('@/lib/observability', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/observability')>()),
    logEvent: mocks.logEvent,
}));

import { DELETE } from './route';

function del(headers: Record<string, string> = {}, host = 'app.example.com'): NextRequest {
    return new NextRequest('https://app.example.com/api/account/passkeys/p1', { method: 'DELETE', headers: { host, ...headers } });
}
const context = { params: Promise.resolve({ id: 'p1' }) };

describe('DELETE /api/account/passkeys/[id]', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
        mocks.deletePasskey.mockResolvedValue(true);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 on a host other than WEBAUTHN_RP_ID', async () => {
        expect((await DELETE(del({}, 'beta.example.com'), context)).status).toBe(404);
        expect(mocks.deletePasskey).not.toHaveBeenCalled();
    });

    it('returns 404 when WEBAUTHN_RP_ID is unset', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect((await DELETE(del(), context)).status).toBe(404);
    });

    it('refuses a cross-origin request', async () => {
        expect((await DELETE(del({ origin: 'https://evil.example.net' }), context)).status).toBe(403);
        expect(mocks.deletePasskey).not.toHaveBeenCalled();
    });

    it('requires a session', async () => {
        mocks.getCurrentUser.mockResolvedValue(null);
        expect((await DELETE(del(), context)).status).toBe(401);
    });

    it('removes the session user\'s passkey with 204 and logs it', async () => {
        const response = await DELETE(del(), context);

        expect(response.status).toBe(204);
        expect(mocks.deletePasskey).toHaveBeenCalledWith('u1', 'p1');
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'auth.passkey.removed', expect.any(Object));
    });

    it('deleting someone else\'s passkey returns 404', async () => {
        mocks.deletePasskey.mockResolvedValue(false);

        expect((await DELETE(del(), context)).status).toBe(404);
        expect(mocks.logEvent).not.toHaveBeenCalledWith('info', 'auth.passkey.removed', expect.anything());
    });
});
