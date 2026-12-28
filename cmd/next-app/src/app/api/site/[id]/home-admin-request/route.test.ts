import { NextRequest } from 'next/server';
import { afterEach, beforeEach, it, expect, vi } from 'vitest';
import { POST } from './route';
import { getCurrentSession, verifySiteAccess } from '@/lib/auth-checks';
import { checkAuthRateLimit } from '@/lib/auth-rate-limit';
import { changeHomeAdminRequest } from '@/lib/home-admin-request';

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: vi.fn(), verifySiteAccess: vi.fn() }));
vi.mock('@/lib/auth-rate-limit', () => ({ checkAuthRateLimit: vi.fn(), requestIp: () => '198.51.100.1' }));
vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() } }));
vi.mock('@/lib/home-admin-request', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/home-admin-request')>(), changeHomeAdminRequest: vi.fn(),
}));
vi.mock('@/lib/observability', () => ({ logEvent: vi.fn(), observeRoute: (_: string, handler: () => unknown) => handler }));
const session = { id: 'member', sessionVersion: 7 };
const valid = { action: 'accept', authorized: true, accepted: true, key: 'a'.repeat(64) };
function submit(body: unknown, origin = 'https://example.test') {
    return POST(new NextRequest('https://example.test/api/site/h/home-admin-request', {
        method: 'POST', headers: { origin }, body: JSON.stringify(body),
    }), { params: Promise.resolve({ id: 'h' }) });
}
afterEach(() => { vi.unstubAllEnvs(); });
beforeEach(() => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'on');
    vi.resetAllMocks();
    vi.mocked(getCurrentSession).mockResolvedValue(session);
    vi.mocked(verifySiteAccess).mockResolvedValue(true);
    vi.mocked(checkAuthRateLimit).mockResolvedValue({ allowed: true });
    vi.mocked(changeHomeAdminRequest).mockResolvedValue(true);
});
it('rejects missing or foreign origin, missing consent, signed out and inaccessible Homes', async () => {
    expect((await submit(valid, '')).status).toBe(403);
    expect((await submit(valid, 'https://elsewhere.test')).status).toBe(403);
    expect((await submit({ ...valid, authorized: false })).status).toBe(400);
    expect((await submit({ ...valid, accepted: 'true' })).status).toBe(400);
    vi.mocked(getCurrentSession).mockResolvedValueOnce(null);
    expect((await submit(valid)).status).toBe(401);
    vi.mocked(verifySiteAccess).mockResolvedValueOnce(false);
    expect((await submit(valid)).status).toBe(403);
    expect(changeHomeAdminRequest).not.toHaveBeenCalled();
});
it('uses only the signed-in member and distinguishes stale forms from success', async () => {
    expect((await submit({ ...valid, accountId: 'other' })).status).toBe(204);
    expect(changeHomeAdminRequest).toHaveBeenCalledWith('h', session, valid.key, 'accept');
    vi.mocked(changeHomeAdminRequest).mockResolvedValueOnce(false);
    expect((await submit({ action: 'withdraw', key: valid.key })).status).toBe(409);
});

it('gates immediate claims independently and requires both attestations', async () => {
    const claim = { ...valid, action: 'claim' };
    try {
        vi.stubEnv('HOME_ADMIN_CLAIMS', 'off');
        expect((await submit(claim)).status).toBe(404);
        vi.stubEnv('HOME_ADMIN_CLAIMS', 'on');
        expect((await submit({ ...claim, accepted: false })).status).toBe(400);
        expect((await submit({ ...claim, authorized: false })).status).toBe(400);
        expect(changeHomeAdminRequest).not.toHaveBeenCalled();
        expect((await submit({ ...claim, accountId: 'other' })).status).toBe(204);
        expect(changeHomeAdminRequest).toHaveBeenCalledWith('h', session, valid.key, 'claim');
    } finally { vi.unstubAllEnvs(); }
});

it('allows self-service without opening manual intake and still permits withdrawal', async () => {
    vi.stubEnv('HOME_ADMIN_REQUESTS', 'off');
    vi.stubEnv('HOME_ADMIN_CLAIMS', 'self-service');
    expect((await submit(valid)).status).toBe(404);
    expect((await submit({ ...valid, action: 'claim', accepted: false })).status).toBe(400);
    expect((await submit({ ...valid, action: 'claim' })).status).toBe(204);
    expect((await submit({ ...valid, action: 'withdraw' })).status).toBe(204);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'false');
    expect((await submit({ ...valid, action: 'claim' })).status).toBe(404);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
    expect((await submit({ ...valid, action: 'claim' })).status).toBe(404);
});

it('rate limits repeated submissions per account and per IP and fails closed when unavailable', async () => {
    vi.mocked(checkAuthRateLimit)
        .mockResolvedValueOnce({ allowed: false, reason: 'rate_limited', retryAfterSeconds: 42 })
        .mockResolvedValueOnce({ allowed: true });
    const limited = await submit(valid);
    expect(limited.status).toBe(429);
    expect(limited.headers.get('Retry-After')).toBe('42');
    expect(limited.headers.get('Cache-Control')).toBe('private, no-store');
    expect(changeHomeAdminRequest).not.toHaveBeenCalled();

    vi.mocked(checkAuthRateLimit)
        .mockResolvedValueOnce({ allowed: true })
        .mockResolvedValueOnce({ allowed: false, reason: 'unavailable', retryAfterSeconds: 5 });
    const unavailable = await submit(valid);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers.get('Retry-After')).toBe('5');
    expect(changeHomeAdminRequest).not.toHaveBeenCalled();
});
