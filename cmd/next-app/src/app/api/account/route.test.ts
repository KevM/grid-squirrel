import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const { currentUser, details, gate } = vi.hoisted(() => ({
    currentUser: vi.fn(), details: vi.fn(), gate: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: currentUser }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getAccountDetails = details; getGateState = gate; } }));
vi.mock('@/lib/observability', () => ({ observeRoute: (_path: string, handler: unknown) => handler }));

const read = () => GET(new NextRequest('https://example.test/api/account?userId=other'));
describe('GET /api/account', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        currentUser.mockResolvedValue({ id: 'member' });
        details.mockResolvedValue({ email: 'member@example.test', email_verified_at: 123, tesla_email: 'private' });
        gate.mockResolvedValue({ is_active: true, has_refresh_token: true });
    });
    afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

    it('uses the caller only and never returns Tesla identity or cacheable data', async () => {
        const response = await read();
        expect(details).toHaveBeenCalledWith('member');
        expect(gate).toHaveBeenCalledWith('member');
        expect(response.headers.get('cache-control')).toContain('no-store');
        expect(await response.json()).toEqual({ email: 'member@example.test', verified: true, tesla: 'connected' });
    });
    it('hides unconfirmed addresses and distinguishes disconnect from reauthorization', async () => {
        details.mockResolvedValue({ email: 'unverified@example.test' });
        gate.mockResolvedValue({ is_active: true, has_refresh_token: false });
        expect(await (await read()).json()).toEqual({ email: null, verified: false, tesla: 'disconnected' });
        gate.mockResolvedValue({ is_active: true, has_refresh_token: true, auth_status: 'revoked' });
        expect((await (await read()).json()).tesla).toBe('reconnect');
    });
    it('rejects missing or inactive accounts and honors the feature switch', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        expect((await read()).status).toBe(404);
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        currentUser.mockResolvedValueOnce(null);
        expect((await read()).status).toBe(401);
        expect(details).not.toHaveBeenCalled();
        gate.mockResolvedValue({ is_active: false });
        expect((await read()).status).toBe(401);
    });
});
