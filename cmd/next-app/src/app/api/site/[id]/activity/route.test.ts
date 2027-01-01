import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';

const mocks = vi.hoisted(() => ({
  verifySiteAccess: vi.fn(),
  isCrossOriginRequest: vi.fn(),
  getSite: vi.fn(),
  touchSiteActivity: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.verifySiteAccess }));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: mocks.isCrossOriginRequest }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, fn: (req: NextRequest, ctx: unknown) => Promise<Response>) => fn,
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.getSite; } }));
vi.mock('@/features/full-history/server/site-activity', () => ({ touchSiteActivity: mocks.touchSiteActivity }));

import { POST } from './route';

const locked: HistoryAccess = {
  state: 'locked',
  activeDays: 3,
  daysNeeded: 7,
  availableOn: null,
  blockedBy: null,
  historyStart: '2024-01-10',
  loadedBack: '2026-06-01',
  progress: null,
  completedAt: null,
};

function activityRequest(): NextRequest {
  return new NextRequest('http://localhost/api/site/s1/activity', { method: 'POST' });
}

describe('/api/site/[id]/activity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCrossOriginRequest.mockReturnValue(false);
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.touchSiteActivity.mockResolvedValue(locked);
  });

  it('returns the access state in the versioned body, with no-store caching', async () => {
    const res = await POST(activityRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(await res.json()).toEqual({ version: 1, access: locked });
    expect(mocks.touchSiteActivity).toHaveBeenCalledWith('s1');
  });

  it('returns a null access for a site without a time zone', async () => {
    mocks.touchSiteActivity.mockResolvedValue(null);
    const res = await POST(activityRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 1, access: null });
  });

  it('returns 401 without counting the visit when the caller has no site access', async () => {
    mocks.verifySiteAccess.mockResolvedValue(false);
    const res = await POST(activityRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(401);
    expect(mocks.touchSiteActivity).not.toHaveBeenCalled();
  });

  it('returns 403 for a cross-origin request without counting the visit', async () => {
    mocks.isCrossOriginRequest.mockReturnValue(true);
    const res = await POST(activityRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(403);
    expect(mocks.touchSiteActivity).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing site without counting the visit', async () => {
    mocks.getSite.mockResolvedValue(null);
    const res = await POST(activityRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(404);
    expect(mocks.touchSiteActivity).not.toHaveBeenCalled();
  });
});
