import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    getCurrentSession: vi.fn(async () => null as { id: string; sessionVersion: number } | null),
    createMobileConnectTicket: vi.fn(async () => 'raw-ticket-secret'),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock('@/lib/accounts/mobile-connect-ticket-repo', () => ({ createMobileConnectTicket: mocks.createMobileConnectTicket }));
vi.mock('@/lib/observability', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/observability')>();
    return { ...actual, logEvent: mocks.logEvent };
});

import { POST } from './route';

const URL_UNDER_TEST = 'https://app.example.com/api/mobile/connect-ticket';

function post(headers: Record<string, string> = {}): NextRequest {
    return new NextRequest(URL_UNDER_TEST, { method: 'POST', headers: { host: 'app.example.com', ...headers } });
}

describe('POST /api/mobile/connect-ticket', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.getCurrentSession.mockResolvedValue({ id: 'user-1', sessionVersion: 7 });
    });
    afterEach(() => vi.unstubAllEnvs());

    it('returns 404 while the accounts sign-in switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        const response = await POST(post());
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ error: 'not_found' });
        expect(mocks.createMobileConnectTicket).not.toHaveBeenCalled();
    });

    it('returns 403 for a cross-origin request', async () => {
        const response = await POST(post({ origin: 'https://evil.example.net' }));
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'forbidden' });
        expect(mocks.createMobileConnectTicket).not.toHaveBeenCalled();
    });

    it('returns 401 without a session', async () => {
        mocks.getCurrentSession.mockResolvedValue(null);
        const response = await POST(post());
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'unauthorized' });
        expect(mocks.createMobileConnectTicket).not.toHaveBeenCalled();
    });

    it('issues a ticket bound to the session user and version, with no-store caching', async () => {
        const response = await POST(post());
        expect(mocks.createMobileConnectTicket).toHaveBeenCalledWith({ userId: 'user-1', sessionVersion: 7 });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ ticket: 'raw-ticket-secret' });
        expect(response.headers.get('cache-control')).toBe('no-store');
    });

    it('logs the issue with an account fingerprint', async () => {
        await POST(post());
        const issued = mocks.logEvent.mock.calls.find(call => call[1] === 'accounts.mobile-connect-ticket.issued');
        expect(issued).toBeDefined();
        expect(issued?.[2]).toEqual({ account: expect.stringMatching(/^[a-f0-9]{16}$/) });
        expect(issued?.[2]).not.toEqual(expect.objectContaining({ account: 'user-1' }));
    });

    it('never logs the ticket', async () => {
        await POST(post());
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('raw-ticket-secret');
    });
});
