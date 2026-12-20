import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    isUserAdmin: vi.fn(),
    put: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({
    isUserAdmin: mocks.isUserAdmin
}));

vi.mock('@vercel/blob', () => ({
    put: mocks.put
}));

import { POST } from './route';

describe('POST /api/upload', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('PROD_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN', 'prod-fixture');
        vi.stubEnv('DEV_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN', 'dev-fixture');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it('returns 401 when non-admin attempts upload', async () => {
        mocks.isUserAdmin.mockResolvedValue(false);

        const req = new Request('http://localhost/api/upload?filename=image.png', {
            method: 'POST',
            body: 'file-content'
        });
        const res = await POST(req);
        expect(res.status).toBe(401);
    });

    it('returns 400 when filename or request body is missing', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);

        // Missing filename
        const reqNoFile = new Request('http://localhost/api/upload', {
            method: 'POST',
            body: 'file-content'
        });
        const resNoFile = await POST(reqNoFile);
        expect(resNoFile.status).toBe(400);

        // Missing body
        const reqNoBody = new Request('http://localhost/api/upload?filename=test.png', {
            method: 'POST'
        });
        const resNoBody = await POST(reqNoBody);
        expect(resNoBody.status).toBe(400);
    });

    it('rejects path traversal or path-like filenames like ../x', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);

        const invalidFilenames = ['../evil.png', 'folder/evil.png', '..\\evil.png'];

        for (const filename of invalidFilenames) {
            const req = new Request(`http://localhost/api/upload?filename=${encodeURIComponent(filename)}`, {
                method: 'POST',
                body: 'file-content'
            });
            const res = await POST(req);
            expect(res.status).toBe(400);
            const data = await res.json();
            expect(data.error).toBe('Invalid filename');
        }
    });

    it.each(['production', 'preview', 'development', undefined])('scopes admin uploads to %s', async scope => {
        vi.stubEnv('VERCEL_ENV', scope);
        mocks.isUserAdmin.mockResolvedValue(true);
        mocks.put.mockResolvedValue({ url: 'https://blob.vercel-storage.com/system-announcements/chart.png' });

        const req = new Request('http://localhost/api/upload?filename=chart.png', {
            method: 'POST',
            body: 'image-binary-data'
        });
        const res = await POST(req);
        expect(res.status).toBe(200);
        const data = await res.json();
        expect(data.url).toContain('chart.png');
        const [name, , options] = mocks.put.mock.calls[0];
        expect(name === 'system-announcements/chart.png').toBe(true);
        expect(options.access === 'public').toBe(true);
        expect(options.token === (scope === 'production' ? 'prod-fixture' : 'dev-fixture')).toBe(true);
    });

    it.each(['production', 'preview'])('never falls back to ambient or backup credentials on %s', async scope => {
        mocks.isUserAdmin.mockResolvedValue(true);
        vi.stubEnv('VERCEL_ENV', scope);
        vi.stubEnv('BLOB_READ_WRITE_TOKEN', 'ambient');
        vi.stubEnv('BACKUP_BLOB_READ_WRITE_TOKEN', 'backup');
        vi.stubEnv(scope === 'production' ? 'PROD_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN'
            : 'DEV_ANNOUNCEMENTS_BLOB_READ_WRITE_TOKEN', ' ');
        const res = await POST(new Request('http://localhost/api/upload?filename=file', { method: 'POST', body: 'x' }));
        expect(res.status).toBe(503);
        expect(mocks.put.mock.calls.length).toBe(0);
    });

    it('keeps provider errors out of output', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);
        mocks.put.mockRejectedValueOnce(new Error('private-detail'));
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const res = await POST(new Request('http://localhost/api/upload?filename=file', { method: 'POST', body: 'x' }));
        expect(res.status).toBe(500);
        expect((await res.text()).includes('private-detail')).toBe(false);
        expect(log.mock.calls.every(args => args.length === 1 && args[0] === 'Announcement image upload failed.')).toBe(true);
    });
});
