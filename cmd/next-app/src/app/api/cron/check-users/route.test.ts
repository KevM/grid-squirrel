import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  shared: vi.fn(() => false),
  reconcile: vi.fn(),
  log: vi.fn(),
  isDevDatabase: vi.fn(async () => false),
  verifyAllUserStatuses: vi.fn(async () => ({ total: 0, skipped: 0, active: 0, inactive: 0, errors: 0 })),
  cleanupExpiredOAuthRecords: vi.fn(async () => ({})),
}));

vi.mock('@/lib/observability', async original => ({
  ...await original<typeof import('@/lib/observability')>(), logEvent: mocks.log,
}));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ isDevDatabase: mocks.isDevDatabase }));
vi.mock('@/lib/user-verification', () => ({
  UserVerification: class { verifyAllUserStatuses = mocks.verifyAllUserStatuses; },
}));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: mocks.shared }));
vi.mock('@/lib/site-membership-daily', () => ({ reconcileDueMemberships: mocks.reconcile }));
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
    mocks.query.mockReset().mockResolvedValue({ rows: [{ blocked: false, overdue: false }] });
    mocks.verifyAllUserStatuses.mockClear();
    mocks.log.mockClear();
  });

  it('asks for the 60 s Hobby limit so the 50 s deadline can finish the run', () => {
    expect(maxDuration).toBe(60);
  });

  it('verifies accounts on production', async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(mocks.verifyAllUserStatuses).toHaveBeenCalledOnce();
  });

  it('only reconciles memberships on opted-in Preview with a Dev marker', async () => {
    vi.stubEnv('VERCEL_ENV', 'preview');
    mocks.isDevDatabase.mockResolvedValue(true);
    mocks.shared.mockReturnValueOnce(true);
    mocks.reconcile.mockResolvedValueOnce({ checked: 2, failed: 0 });
    const response = await GET(request());
    expect(await response.json()).toEqual({ success: true, memberships: { checked: 2, failed: 0 } });
    expect(mocks.reconcile).toHaveBeenCalledWith(expect.any(Number), 'preview');
    expect(mocks.verifyAllUserStatuses).not.toHaveBeenCalled();
    expect(mocks.query).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('leaves the dev copy alone: its scrubbed accounts would be rewritten every day', async () => {
    mocks.isDevDatabase.mockResolvedValue(true);
    const response = await GET(request());
    expect(await response.json()).toEqual({ success: true, stopped: 'dev-database' });
    expect(mocks.query).not.toHaveBeenCalled();
    expect(mocks.verifyAllUserStatuses).not.toHaveBeenCalled();
  });
});
