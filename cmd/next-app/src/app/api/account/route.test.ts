import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GET } from './route';

const { currentUser, details, gate, homes } = vi.hoisted(() => ({
    currentUser: vi.fn(), details: vi.fn(), gate: vi.fn(), homes: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getPowerwallsForUser = homes; } }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: currentUser }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getAccountDetails = details; getGateState = gate; } }));
vi.mock('@/lib/observability', () => ({ observeRoute: (_path: string, handler: unknown) => handler }));

const read = () => GET(new NextRequest('https://example.test/api/account?userId=other'));
describe('GET /api/account', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        homes.mockResolvedValue([]);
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
    it('returns the account creation time in milliseconds without the internal identifier', async () => {
        details.mockResolvedValue({ id: 'private', created_at: new Date('2024-03-10T12:00:00Z') });
        expect(await (await read()).json()).toEqual({
            email: null, verified: false, tesla: 'connected', memberSince: 1710072000000,
        });
    });
    it('returns only known equipment facts for the signed-in member’s homes', async () => {
        homes.mockResolvedValue([
            { id: 'a', count: 2, model: 'Powerwall 3', installed: '2024-01-02', systemDate: '2022-03-04', serial: 'private' },
            { id: 'b', count: 1, model: 'ac_powerwall', systemDate: '2020-03-01T00:00:00+10:00' },
            { id: 'c', count: -1, model: 'unknown', installed: '2025-02-30' },
        ]);
        expect((await (await read()).json()).powerwalls).toEqual({
            a: { count: 2, model: 'Powerwall 3', installed: '2024-01-02' },
            b: { count: 1, systemDate: '2020-03-01' },
        });
        expect(homes).toHaveBeenCalledWith('member');
    });
    it('hides unconfirmed addresses and distinguishes disconnect from reauthorization', async () => {
        details.mockResolvedValue({ email: 'unverified@example.test' });
        gate.mockResolvedValue({ is_active: true, has_refresh_token: false });
        expect(await (await read()).json()).toEqual({ email: null, verified: false, tesla: 'disconnected' });
        gate.mockResolvedValue({ is_active: true, has_refresh_token: true, auth_status: 'revoked' });
        expect((await (await read()).json()).tesla).toBe('reconnect');
        expect(homes).not.toHaveBeenCalled();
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
