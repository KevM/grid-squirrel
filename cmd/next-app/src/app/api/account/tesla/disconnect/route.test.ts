import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { POST } from './route';

const { currentUser, getConnectionClient, disconnectTesla, logEvent, flushLogEvents } = vi.hoisted(() => ({
    currentUser: vi.fn(), getConnectionClient: vi.fn(), disconnectTesla: vi.fn(), logEvent: vi.fn(), flushLogEvents: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: currentUser }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getConnectionClient = getConnectionClient; disconnectTesla = disconnectTesla; } }));
vi.mock('@/lib/observability', () => ({
    observeRoute: (_path: string, handler: unknown) => handler, logEvent, flushLogEvents,
}));

function post(origin = 'https://app.example.com') {
    return POST(new NextRequest('https://app.example.com/api/account/tesla/disconnect', {
        method: 'POST', headers: { host: 'app.example.com', origin },
    }));
}

describe('POST /api/account/tesla/disconnect', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        getConnectionClient.mockResolvedValue('tesla:gridsquirrel');
        currentUser.mockResolvedValue({ id: 'user-1' });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.resetAllMocks();
    });

    it('hides the endpoint when accounts are off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        expect((await post()).status).toBe(404);
        expect(currentUser).not.toHaveBeenCalled();
        expect(disconnectTesla).not.toHaveBeenCalled();
    });

    it('rejects cross-origin requests before checking the session', async () => {
        const response = await post('https://evil.example.net');
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: 'forbidden' });
        expect(currentUser).not.toHaveBeenCalled();
        expect(disconnectTesla).not.toHaveBeenCalled();
    });

    it('requires a signed-in account', async () => {
        currentUser.mockResolvedValue(null);
        const response = await post();
        expect(response.status).toBe(401);
        expect(await response.json()).toEqual({ error: 'unauthorized' });
        expect(disconnectTesla).not.toHaveBeenCalled();
    });

    it('still disconnects when the telemetry lookup fails', async () => {
        getConnectionClient.mockRejectedValue(new Error('user-1'));
        disconnectTesla.mockResolvedValue('disconnected');
        expect((await post()).status).toBe(204);
        expect(JSON.stringify(logEvent.mock.calls)).not.toContain('user-1');
    });

    it.each([
        ['disconnected', 204, 'info'],
        ['already_disconnected', 409, 'info'],
        ['battery_saver_active', 423, 'info'],
        ['failed', 500, 'error'],
    ] as const)('reports %s without revealing account details', async (outcome, status, level) => {
        if (outcome === 'failed') disconnectTesla.mockRejectedValue(new Error('user-1'));
        else disconnectTesla.mockResolvedValue(outcome);
        const response = await post();
        expect(disconnectTesla).toHaveBeenCalledExactlyOnceWith('user-1');
        expect(response.status).toBe(status);
        if (status === 204) expect(response.body).toBeNull();
        else expect(await response.json()).toEqual({ error: outcome });
        expect(logEvent).toHaveBeenCalledExactlyOnceWith(level, 'account.tesla.disconnect', { outcome, connectionClient: 'tesla:gridsquirrel' });
        expect(flushLogEvents).toHaveBeenCalledOnce();
    });
});
