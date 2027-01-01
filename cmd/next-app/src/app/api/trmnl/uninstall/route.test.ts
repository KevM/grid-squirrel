import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    logEvent: vi.fn(),
    deleteInstallation: vi.fn(),
}));

vi.mock('@/lib/observability', () => ({ logEvent: mocks.logEvent }));
vi.mock('@/features/trmnl/server/trmnl-service', () => ({
    TrmnlService: class {
        deleteInstallation = mocks.deleteInstallation;
    }
}));

// Pausing device updates must never prevent uninstall.
vi.mock('@/lib/emergency-controls', () => ({ isPaused: async () => true }));

import { POST } from './route';

describe('POST /api/trmnl/uninstall', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    it('does not look up malformed installation identifiers', async () => {
        const response = await POST(new Request('https://example.test', {
            method: 'POST', body: JSON.stringify({ user_uuid: ['fixture'] }),
        }));
        expect(response.status).toBe(400);
        expect(mocks.deleteInstallation.mock.calls.length).toBe(0);
    });

    it('returns 400 when user_uuid is missing in body', async () => {
        const req = new Request('http://localhost/api/trmnl/uninstall', {
            method: 'POST',
            body: JSON.stringify({})
        });
        const res = await POST(req);
        expect(res.status).toBe(400);
        const data = await res.json();
        expect(data.error).toBe('Missing user_uuid');
    });

    const send = (authorization: string) => POST(new Request('https://example.test/api/trmnl/uninstall', {
        method: 'POST', headers: { authorization }, body: JSON.stringify({ user_uuid: 'display' }),
    }));

    it.each(['', 'Bearer ', 'Basic secret', 'Bearer token extra'])('rejects malformed authorization before lookup (%s)', async header => {
        expect((await send(header)).status).toBe(401);
        expect(mocks.deleteInstallation).not.toHaveBeenCalled();
    });

    it.each([true, false])('acknowledges matched and unmatched uninstalls identically (%s)', async deleted => {
        mocks.deleteInstallation.mockResolvedValueOnce(deleted);
        const response = await send('Bearer fixture');
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ success: true });
        expect(mocks.deleteInstallation).toHaveBeenCalledWith('display', 'fixture');
    });
});
