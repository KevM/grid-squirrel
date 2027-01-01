import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { HistoryAccess } from '@/features/full-history/contracts/history-access-contract';

const mocks = vi.hoisted(() => ({
  verifySiteAccess: vi.fn(),
  isCrossOriginRequest: vi.fn(),
  getSite: vi.fn(),
  optInFullHistory: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: mocks.verifySiteAccess }));
vi.mock('@/lib/request-security', () => ({ isCrossOriginRequest: mocks.isCrossOriginRequest }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_name: string, fn: (req: NextRequest, ctx: unknown) => Promise<Response>) => fn,
  setLogContext: vi.fn(),
}));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = mocks.getSite; } }));
vi.mock('@/lib/db', () => ({ pool: {} }));
vi.mock('@/features/full-history/server/opt-in', () => ({ optInFullHistory: mocks.optInFullHistory }));

import { POST } from './route';

const loading: HistoryAccess = {
  state: 'loading',
  activeDays: 10,
  daysNeeded: 7,
  availableOn: null,
  blockedBy: null,
  historyStart: '2024-01-10',
  loadedBack: '2026-06-01',
  progress: null,
  completedAt: null,
};

function optInRequest(): NextRequest {
  return new NextRequest('http://localhost/api/site/s1/history/opt-in', { method: 'POST' });
}

describe('/api/site/[id]/history/opt-in', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.isCrossOriginRequest.mockReturnValue(false);
    mocks.verifySiteAccess.mockResolvedValue(true);
    mocks.getSite.mockResolvedValue({ id: 's1', user_id: 'u1', timezone: 'UTC' });
    mocks.optInFullHistory.mockResolvedValue(loading);
  });

  it('returns the new access state in the versioned body, with no-store caching', async () => {
    const res = await POST(optInRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store, max-age=0');
    expect(await res.json()).toEqual({ version: 1, access: loading });
    expect(mocks.optInFullHistory).toHaveBeenCalledWith(expect.anything(), 's1', expect.any(Date));
  });

  it('returns a null access for a site without a time zone', async () => {
    mocks.optInFullHistory.mockResolvedValue(null);
    const res = await POST(optInRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ version: 1, access: null });
  });

  it('returns 401 without opting in when the caller has no site access', async () => {
    mocks.verifySiteAccess.mockResolvedValue(false);
    const res = await POST(optInRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(401);
    expect(mocks.optInFullHistory).not.toHaveBeenCalled();
  });

  it('returns 403 for a cross-origin request without opting in', async () => {
    mocks.isCrossOriginRequest.mockReturnValue(true);
    const res = await POST(optInRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(403);
    expect(mocks.optInFullHistory).not.toHaveBeenCalled();
  });

  it('returns 404 for a missing site without opting in', async () => {
    mocks.getSite.mockResolvedValue(null);
    const res = await POST(optInRequest(), { params: Promise.resolve({ id: 's1' }) });
    expect(res.status).toBe(404);
    expect(mocks.optInFullHistory).not.toHaveBeenCalled();
  });
});
