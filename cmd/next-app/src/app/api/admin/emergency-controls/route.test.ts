import { beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { getCurrentSession, isUserAdmin } from '@/lib/auth-checks';
import { changeControl, readControls } from '@/lib/emergency-controls';
import { accountFingerprint } from '@/lib/observability';
import { GET, POST } from './route';

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: vi.fn(), isUserAdmin: vi.fn() }));
vi.mock('@/lib/emergency-controls', () => ({ changeControl: vi.fn(), readControls: vi.fn() }));

const origin = 'https://gridsquirrel.app';
const input = { control: 'ai_paused', paused: true, revision: 2 };
function request(body: unknown = input, source = origin) {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (source) headers.set('origin', source);
    return new NextRequest(origin + '/api/admin/emergency-controls', {
        method: 'POST', headers, body: JSON.stringify(body),
    });
}

beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getCurrentSession).mockResolvedValue({ id: 'admin', sessionVersion: 1 });
    vi.mocked(isUserAdmin).mockResolvedValue(true);
});

it('protects both settings and changes from non-admins', async () => {
    vi.mocked(isUserAdmin).mockResolvedValue(false);
    expect((await GET(request())).status).toBe(403);
    expect((await POST(request())).status).toBe(403);
    expect(readControls).not.toHaveBeenCalled();
    expect(changeControl).not.toHaveBeenCalled();
});

it('requires a session and an explicit same-origin request', async () => {
    for (const source of ['', 'https://example.org']) expect((await POST(request(input, source))).status).toBe(403);
    vi.mocked(getCurrentSession).mockResolvedValue(null);
    expect((await POST(request())).status).toBe(403);
    expect(changeControl).not.toHaveBeenCalled();
});

it('rejects malformed or oversized changes before calling the database', async () => {
    for (const invalid of [{ control: 'constructor' }, { paused: 'false' }, { revision: -1 }, { revision: 2.1 }]) {
        expect((await POST(request({ ...input, ...invalid }))).status).toBe(400);
    }
    expect((await POST(request('x'.repeat(1024)))).status).toBe(413);
    expect(changeControl).not.toHaveBeenCalled();
});

it('records the operator fingerprint and requires refresh after a conflict', async () => {
    vi.mocked(changeControl).mockResolvedValueOnce(true).mockResolvedValueOnce(false);
    const result = await POST(request());
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toContain('no-store');
    expect(changeControl).toHaveBeenCalledWith('ai_paused', true, 2, accountFingerprint('admin'));
    expect((await POST(request())).status).toBe(409);
});
