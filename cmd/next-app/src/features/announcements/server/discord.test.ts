import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deleteDiscordAnnouncement, sendDiscordAnnouncement, updateDiscordAnnouncement } from './discord';

const announcement = { id: '1', title: 'Title', content: 'Body', created_at: new Date(), updated_at: new Date() };
const request = vi.fn();

async function exercise() {
    await sendDiscordAnnouncement(announcement);
    await updateDiscordAnnouncement('123', announcement);
    await deleteDiscordAnnouncement('123');
}

describe('announcement webhook', () => {
    beforeEach(() => {
        request.mockReset();
        vi.stubGlobal('fetch', request);
        vi.stubEnv('DISCORD_ANNOUNCEMENTS_WEBHOOK_URL', 'https://example.invalid/test');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    it.each(['preview', 'development', undefined, 'staging'])('blocks every operation on %s', async scope => {
        vi.stubEnv('VERCEL_ENV', scope);
        await exercise();
        expect(request.mock.calls.length).toBe(0);
    });

    it('sends, updates and deletes only with production configuration', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        request.mockImplementation(async () => Response.json({ id: '123' }));
        await exercise();
        expect(request.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'PATCH', 'DELETE']);
        expect(request.mock.calls.every(([, init]) => init.redirect === 'error')).toBe(true);
    });

    it('does not log thrown provider details', async () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        request.mockRejectedValue(new Error('private-detail'));
        await exercise();
        expect(log.mock.calls.length).toBe(3);
        expect(log.mock.calls.every(args => args.length === 1 && typeof args[0] === 'string'
            && !args[0].includes('private-detail'))).toBe(true);
    });
});
