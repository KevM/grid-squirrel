import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  log: vi.fn(),
  isDevDatabase: vi.fn(async () => false),
  verifyAllUserStatuses: vi.fn(async () => ({ total: 0, skipped: 0, active: 0, inactive: 0, errors: 0 })),
  cleanupExpiredOAuthRecords: vi.fn(async () => ({})),
}));

vi.mock('@/lib/observability', async original => ({
  ...await original<typeof import('@/lib/observability')>(), logEvent: mocks.log,
}));
vi.mock('@/lib/support-access/grants', () => ({ reconcileGrantEnds: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ isDevDatabase: mocks.isDevDatabase }));
vi.mock('@/lib/user-repo', () => ({
  UserRepo: class { verifyAllUserStatuses = mocks.verifyAllUserStatuses; },
}));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: () => false }));
vi.mock('@/lib/site-membership-daily', () => ({ reconcileDueMemberships: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class {} }));
vi.mock('@/lib/oauth/oauth-repo', () => ({ cleanupExpiredOAuthRecords: mocks.cleanupExpiredOAuthRecords }));

import { GET, maxDuration } from './route';

const request = () => new NextRequest('https://example.test/api/cron/check-users', {
  headers: { authorization: 'Bearer secret' },
});

describe('check-users cron', () => {
  beforeEach(() => {
    vi.stubEnv('CRON_SECRET', 'secret');
    mocks.isDevDatabase.mockResolvedValue(false);
    mocks.query.mockReset().mockResolvedValue({ rows: [{ removed: '0', overdue: false }] });
    mocks.verifyAllUserStatuses.mockClear();
    mocks.log.mockClear();
  });

  it('asks for the 60 s Hobby limit so the 50 s deadline can finish the run', () => {
    expect(maxDuration).toBe(60);
  });

  it('verifies accounts on production', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.query.mock.calls[0][0].includes('public.purge_support_audits()')).toBe(true);
    expect(mocks.verifyAllUserStatuses).toHaveBeenCalledOnce();
  });

  it('reports a missed audit deadline without including row details', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ removed: '1', overdue: true }] });
    expect((await GET(request())).status).toBe(200);
    const alerts = mocks.log.mock.calls.filter(call => call[1] === 'support-access.purge.overdue');
    expect(alerts.length).toBe(1);
    expect(alerts[0].length).toBe(2);
  });

  it('continues verification after a failed purge and retries on the next run', async () => {
    mocks.query.mockRejectedValueOnce(new Error());
    await GET(request());
    await GET(request());
    expect(mocks.verifyAllUserStatuses).toHaveBeenCalledTimes(2);
    expect(mocks.query.mock.calls.filter(([sql]) => sql.includes('public.purge_support_audits()'))).toHaveLength(2);
  });

  it('leaves the dev copy alone: its scrubbed accounts would be rewritten every day', async () => {
    mocks.isDevDatabase.mockResolvedValue(true);
    const response = await GET(request());
    expect(await response.json()).toEqual({ success: true, stopped: 'dev-database' });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.verifyAllUserStatuses).not.toHaveBeenCalled();
  });
});
