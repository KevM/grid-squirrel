import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { POST } from './route';

const mocks = vi.hoisted(() => ({
  restart: vi.fn(), getUserHistoryRetryAfter: vi.fn(), getStoredHistorySummary: vi.fn(),
}));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: async () => true }));
vi.mock('@/lib/observability', () => ({ observeRoute: (_path: string, fn: () => Promise<Response>) => fn, setLogContext: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({
  SiteRepo: class {
    async getSite() { return { id: 'home', timezone: 'UTC', user_id: 'owner', token_owner_id: 'connection' }; }
  },
}));
vi.mock('@/lib/history-onboarding-repo', () => ({
  HistoryOnboardingRepo: class {
    restart = mocks.restart;
    getUserHistoryRetryAfter = mocks.getUserHistoryRetryAfter;
    getStoredHistorySummary = mocks.getStoredHistorySummary;
  },
}));
vi.mock('@/features/solar/server/solar-layout-repo', () => ({
  SolarLayoutRepo: class { async getBySiteId() { return null; } },
}));

it('uses the restarted row without reading it back and checks the connection owner for throttling', async () => {
  mocks.restart.mockResolvedValue({ status: 'active', checkedUntil: '2026-10-02', oldestChecked: '2026-10-02' });
  mocks.getStoredHistorySummary.mockResolvedValue(null);
  mocks.getUserHistoryRetryAfter.mockResolvedValue(null);
  const response = await POST(new NextRequest('https://app.test/api/site/home/onboarding/restart', {
    method: 'POST', headers: { origin: 'https://app.test' },
  }), { params: Promise.resolve({ id: 'home' }) });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ onboarding: { status: 'active' }, solarLayout: null, storedHistory: null });
  expect(mocks.getUserHistoryRetryAfter).toHaveBeenCalledWith('connection');
  expect(mocks.getStoredHistorySummary).toHaveBeenCalledWith('home', 'UTC');
});
