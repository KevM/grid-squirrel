import { beforeEach, expect, it, vi } from 'vitest';
import { GET } from './route';

const mock = vi.hoisted(() => ({
  user: vi.fn(), access: vi.fn(), member: vi.fn(), read: vi.fn(), active: vi.fn(), restored: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mock.user, verifySiteAccess: mock.access }));
vi.mock('@/lib/tesla-client-factory', () => ({ createMemberCommandClient: mock.member }));
vi.mock('@/features/battery-saver/server/battery-hold-repo', () => ({
  BatteryHoldRepo: class {
    getStartClaimKey() { return 'device'; }
    getActiveHoldForClaim = mock.active;
    getLatestRestoredHoldForClaim = mock.restored;
  },
}));

function lookup(headers?: HeadersInit) {
  return GET(new Request('https://example.invalid/', { headers }), { params: Promise.resolve({ id: 'home' }) });
}

beforeEach(() => {
  vi.resetAllMocks();
  mock.user.mockResolvedValue({ id: 'member' });
  mock.access.mockResolvedValue(true);
  mock.member.mockResolvedValue({ getEnergySiteInfo: mock.read });
  mock.read.mockResolvedValue({ id: 'device', backup_reserve_percent: 20, extra: 'omitted' });
});

it('returns only the requested home, reserve and lookup time without caching', async () => {
  const response = await lookup();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('no-store');
  const body = await response.json();
  expect(Object.keys(body).sort()).toEqual(['checkedAt', 'reserve', 'siteID']);
  expect(body.reserve).toBe(20);
  expect(body.siteID).toBe('home');
  expect(Number.isFinite(Date.parse(body.checkedAt))).toBe(true);
  expect(mock.member).toHaveBeenCalledWith('home', 'member', { rateLimit: 'surface' });
  expect(mock.read).toHaveBeenCalledExactlyOnceWith('home');
});

it('requires same-origin access, a session, home access and a usable personal mapping', async () => {
  expect((await lookup({ origin: 'https://other.invalid' })).status).toBe(403);
  mock.user.mockResolvedValueOnce(null);
  expect((await lookup()).status).toBe(403);
  mock.access.mockResolvedValueOnce(false);
  expect((await lookup()).status).toBe(403);
  expect(mock.member).not.toHaveBeenCalled();
  mock.member.mockResolvedValueOnce(null);
  expect((await lookup()).status).toBe(503);
  expect(mock.read).not.toHaveBeenCalled();
});

it.each([undefined, null, '20', -1, 101, 20.5])('rejects invalid readings %#', async value => {
  mock.read.mockResolvedValue({ id: 'device', backup_reserve_percent: value });
  expect((await lookup()).status).toBe(503);
});

it('suppresses mismatched equipment, active holds and lagging restored targets', async () => {
  mock.read.mockResolvedValueOnce({ id: 'other', backup_reserve_percent: 20 });
  expect((await lookup()).status).toBe(503);
  mock.active.mockResolvedValueOnce({});
  expect((await lookup()).status).toBe(503);
  mock.restored.mockResolvedValue({ restored_at: new Date(), original_reserve: 5, target_reserve: 20 });
  expect((await lookup()).status).toBe(503);
});

it('redacts provider failures', async () => {
  mock.read.mockRejectedValue(new Error('synthetic failure'));
  const response = await lookup();
  expect(response.status).toBe(503);
  expect((await response.text()) === '{"error":"reserve_unavailable"}').toBe(true);
});
