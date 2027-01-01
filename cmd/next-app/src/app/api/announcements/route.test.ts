import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    isUserAdmin: vi.fn(),
    getCurrentUser: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    delete: vi.fn(),
    attachDiscordMessage: vi.fn(),
    getAll: vi.fn(),
    getLatest: vi.fn(),
    sendDiscordAnnouncement: vi.fn(),
    updateDiscordAnnouncement: vi.fn(),
    deleteDiscordAnnouncement: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({
    isUserAdmin: mocks.isUserAdmin,
    getCurrentUser: mocks.getCurrentUser,
}));

vi.mock('@/features/announcements/server/announcement-repo', () => ({
    AnnouncementRepo: class {
        create = mocks.create;
        update = mocks.update;
        delete = mocks.delete;
        attachDiscordMessage = mocks.attachDiscordMessage;
        getAll = mocks.getAll;
        getLatest = mocks.getLatest;
    }
}));

vi.mock('@/features/announcements/server/discord', () => ({
    sendDiscordAnnouncement: mocks.sendDiscordAnnouncement,
    updateDiscordAnnouncement: mocks.updateDiscordAnnouncement,
    deleteDiscordAnnouncement: mocks.deleteDiscordAnnouncement,
}));

import { GET, POST, PUT, DELETE } from './route';

describe('/api/announcements', () => {
    beforeEach(() => {
        vi.clearAllMocks();
    });

    describe('GET', () => {
        it('returns all announcements or latest based on query param', async () => {
            mocks.getAll.mockResolvedValue([{ id: '1', title: 'Test' }]);
            const req = adminRequest('http://localhost/api/announcements');
            const res = await GET(req);
            expect(res.status).toBe(200);
            expect(await res.json()).toEqual([{ id: '1', title: 'Test' }]);

            mocks.getLatest.mockResolvedValue({ id: '2', title: 'Latest' });
            const reqLatest = adminRequest('http://localhost/api/announcements?latest=true');
            const resLatest = await GET(reqLatest);
            expect(resLatest.status).toBe(200);
            expect(await resLatest.json()).toEqual({ id: '2', title: 'Latest' });
        });
    });

    it('attaches only the message ID after sending, preserving concurrent edits', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);
        mocks.create.mockResolvedValue({ id: 'a', title: 'First', content: 'Body' });
        mocks.sendDiscordAnnouncement.mockResolvedValue('message');
        mocks.attachDiscordMessage.mockResolvedValue({ id: 'a', title: 'Newer' });
        const response = await POST(adminRequest('http://localhost/api/announcements', {
            method: 'POST', body: JSON.stringify({ title: 'First', content: 'Body' }),
        }));
        expect(await response.json()).toMatchObject({ title: 'Newer' });
        expect(mocks.attachDiscordMessage).toHaveBeenCalledWith('a', 'message');
        expect(mocks.update).not.toHaveBeenCalled();
    });

    it('does not change Discord when persistence fails', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);
        mocks.update.mockRejectedValueOnce(new Error('write failed'));
        mocks.delete.mockRejectedValueOnce(new Error('write failed'));
        const url = 'http://localhost/api/announcements?id=a';
        const body = JSON.stringify({ id: 'a', title: 'T', content: 'C' });
        expect((await PUT(adminRequest(url, { method: 'PUT', body }))).status).toBe(500);
        expect((await DELETE(adminRequest(url, { method: 'DELETE' }))).status).toBe(500);
        expect(mocks.updateDiscordAnnouncement).not.toHaveBeenCalled();
        expect(mocks.deleteDiscordAnnouncement).not.toHaveBeenCalled();
    });

    it.each(['{', '{"title":"T","content":"C","createdAt":"invalid"}'])('rejects invalid drafts before writing', async body => {
        mocks.isUserAdmin.mockResolvedValue(true);
        const response = await POST(adminRequest('http://localhost/api/announcements', { method: 'POST', body }));
        expect(response.status).toBe(400);
        expect(mocks.create).not.toHaveBeenCalled();
    });

    describe('POST', () => {
        it('returns 401 when non-admin attempts to create announcement', async () => {
            mocks.isUserAdmin.mockResolvedValue(false);

            const req = adminRequest('http://localhost/api/announcements', {
                method: 'POST',
                body: JSON.stringify({ title: 'T', content: 'C' })
            });
            const res = await POST(req);
            expect(res.status).toBe(401);
        });

        it('validates title and content and records author ID', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            mocks.getCurrentUser.mockResolvedValue({ id: 'admin-user-1' });

            // Missing title
            const reqBad = adminRequest('http://localhost/api/announcements', {
                method: 'POST',
                body: JSON.stringify({ content: 'Only content' })
            });
            const resBad = await POST(reqBad);
            expect(resBad.status).toBe(400);

            // Valid payload
            mocks.create.mockResolvedValue({ id: 'ann-1', title: 'Title', content: 'Content', author_id: 'admin-user-1' });
            mocks.sendDiscordAnnouncement.mockResolvedValue(null);

            const reqOk = adminRequest('http://localhost/api/announcements', {
                method: 'POST',
                body: JSON.stringify({ title: 'Title', content: 'Content' })
            });
            const resOk = await POST(reqOk);
            expect(resOk.status).toBe(201);
            expect(mocks.create).toHaveBeenCalledWith('Title', 'Content', 'admin-user-1', undefined);
        });

        it('does not fail announcement creation if Discord send fails', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            mocks.getCurrentUser.mockResolvedValue({ id: 'admin-user-1' });
            mocks.create.mockResolvedValue({ id: 'ann-1', title: 'Title', content: 'Content' });
            mocks.sendDiscordAnnouncement.mockRejectedValue(new Error('Discord Webhook Failed'));

            const req = adminRequest('http://localhost/api/announcements', {
                method: 'POST',
                body: JSON.stringify({ title: 'Title', content: 'Content' })
            });
            const res = await POST(req);
            expect(res.status).toBe(201);
            const data = await res.json();
            expect(data.id).toBe('ann-1');
        });
    });

    describe('PUT', () => {
        it('returns 401 for non-admin', async () => {
            mocks.isUserAdmin.mockResolvedValue(false);
            const req = adminRequest('http://localhost/api/announcements', {
                method: 'PUT',
                body: JSON.stringify({ id: 'ann-1', title: 'T', content: 'C' })
            });
            const res = await PUT(req);
            expect(res.status).toBe(401);
        });

        it('returns 404 for missing announcement', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            mocks.update.mockResolvedValue(null);

            const req = adminRequest('http://localhost/api/announcements', {
                method: 'PUT',
                body: JSON.stringify({ id: 'nonexistent-id', title: 'T', content: 'C' })
            });
            const res = await PUT(req);
            expect(res.status).toBe(404);
        });

        it('swallows Discord update failures', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            mocks.updateDiscordAnnouncement.mockRejectedValue(new Error('Discord API Error'));
            mocks.update.mockResolvedValue({ discord_message_id: 'disc-1', id: 'ann-1', title: 'Updated Title', content: 'C' });

            const req = adminRequest('http://localhost/api/announcements', {
                method: 'PUT',
                body: JSON.stringify({ id: 'ann-1', title: 'Updated Title', content: 'C' })
            });
            const res = await PUT(req);
            expect(res.status).toBe(200);
            expect(mocks.updateDiscordAnnouncement).toHaveBeenCalledWith('disc-1', expect.objectContaining({ title: 'Updated Title' }));
            expect(await res.json()).toMatchObject({ id: 'ann-1', title: 'Updated Title', content: 'C' });
        });
    });

    describe('DELETE', () => {
        it('returns 401 for non-admin', async () => {
            mocks.isUserAdmin.mockResolvedValue(false);
            const req = adminRequest('http://localhost/api/announcements?id=1', { method: 'DELETE' });
            const res = await DELETE(req);
            expect(res.status).toBe(401);
        });

        it('returns 400 when id query parameter is missing', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            const req = adminRequest('http://localhost/api/announcements', { method: 'DELETE' });
            const res = await DELETE(req);
            expect(res.status).toBe(400);
        });

        it('swallows Discord delete failures', async () => {
            mocks.isUserAdmin.mockResolvedValue(true);
            mocks.deleteDiscordAnnouncement.mockRejectedValue(new Error('Discord API Error'));
            mocks.delete.mockResolvedValue('disc-1');

            const req = adminRequest('http://localhost/api/announcements?id=ann-1', { method: 'DELETE' });
            const res = await DELETE(req);
            expect(res.status).toBe(200);
            expect(mocks.delete).toHaveBeenCalledWith('ann-1');
            expect(mocks.deleteDiscordAnnouncement).toHaveBeenCalledWith('disc-1');
        });
    });
});

function adminRequest(url: string, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    headers.set('origin', 'http://localhost');
    return new Request(url, { ...init, headers });
}

it('requires a trusted browser origin for every announcement write', async () => {
    for (const handler of [POST, PUT, DELETE]) {
        for (const origin of ['', 'https://other.test']) {
            const request = new Request('http://localhost/api/announcements', {
                method: handler.name, headers: origin ? { origin } : {},
            });
            expect((await handler(request)).status).toBe(403);
        }
    }
});
