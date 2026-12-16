import { beforeEach, describe, expect, it, vi } from 'vitest';
import { logEvent } from '../observability';
import { loadTeslaConnection } from './tesla-connection-view';

vi.mock('../observability', { spy: true });

const active = { has_refresh_token: true, email_verified: true, has_tesla_subject: true };
const gateState = vi.fn(async () => active);
const getUserInfo = vi.fn();
const client = vi.fn(async () => ({ getUserInfo }));
const connectionClient = vi.fn(async () => 'tesla:gridsquirrel' as const);
const deps = { gateState, client, connectionClient };

describe('loadTeslaConnection', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.mocked(logEvent).mockImplementation(() => {});
    });

    it.each([null, { ...active, has_refresh_token: false }])('skips Tesla for a missing connection (%j)', async state => {
        expect(await loadTeslaConnection('user-1', { ...deps, gateState: async () => state }))
            .toEqual({ state: 'not_connected' });
        expect(client).not.toHaveBeenCalled();
    });

    it('skips the client when the gate requires reconnecting', async () => {
        expect(await loadTeslaConnection('user-1', {
            ...deps, gateState: async () => ({ ...active, auth_status: 'revoked' }),
        })).toEqual({ state: 'unreachable' });
        expect(client).not.toHaveBeenCalled();
    });

    it('handles an unavailable client', async () => {
        expect(await loadTeslaConnection('user-1', { ...deps, client: async () => null }))
            .toEqual({ state: 'unreachable' });
    });

    it('handles a failed profile request and logs only safe error fields', async () => {
        getUserInfo.mockRejectedValueOnce(new Error('owner@example.com'));
        expect(await loadTeslaConnection('user-1', deps)).toEqual({ state: 'unreachable' });
        expect(logEvent).toHaveBeenCalledWith('warn', 'account.tesla.profile_failed', { errorName: 'Error' });
    });

    it('maps the profile and the connected app without exposing the subject', async () => {
        getUserInfo.mockResolvedValueOnce({
            email: 'owner@example.com', full_name: 'Example', profile_image_url: 'https://example.com/photo', sub: 'sub-1',
        });
        expect(await loadTeslaConnection('user-1', deps)).toEqual({
            state: 'connected', fullName: 'Example', email: 'owner@example.com',
            photoUrl: 'https://example.com/photo', app: 'tesla:gridsquirrel',
        });
        expect(connectionClient).toHaveBeenCalledWith('user-1');
    });
});
