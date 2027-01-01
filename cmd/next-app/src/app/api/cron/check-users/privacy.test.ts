import { readFileSync } from 'node:fs';
import { NextRequest } from 'next/server';
import { expect, it, vi } from 'vitest';
import { GET } from './route';

const mocks = vi.hoisted(() => ({ query: vi.fn(), log: vi.fn() }));
vi.mock('@/lib/cron-auth', () => ({ authorizeCron: () => null }));
vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/history-archive/bucket-guard', () => ({ isDevDatabase: async () => false }));
vi.mock('@/lib/observability', () => ({
  observeRoute: (_: string, handler: unknown) => handler, logEvent: mocks.log, flushLogEvents: vi.fn(),
}));
vi.mock('@/lib/user-verification', () => ({ UserVerification: class { verifyAllUserStatuses = vi.fn() } }));
vi.mock('@/lib/site-membership-flag', () => ({ siteMembershipEnabled: () => false }));
vi.mock('@/lib/site-membership-daily', () => ({ reconcileDueMemberships: vi.fn() }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class {} }));
vi.mock('@/lib/oauth/oauth-repo', () => ({ cleanupExpiredOAuthRecords: vi.fn() }));

it('reports pending archive deadlines without retrying storage', async () => {
  mocks.query.mockResolvedValueOnce({ rows: [{ blocked: true, overdue: true }] });
  const response = await GET(new NextRequest('https://example.test/api/cron/check-users'));
  expect(response.status).toBe(200);
  expect(mocks.log).toHaveBeenCalledWith('error', 'history-archive.erasure.overdue');
  expect(mocks.query.mock.calls[0][0].trim()).toMatch(/^SELECT /);
});

it('covers archive errors in the existing service failure rules', () => {
  const rules = readFileSync('../../docs/operations/service-failures.apl', 'utf8').split("(['pwusage']");
  const sources = ['src/app/api/cron/check-users/route.ts',
    'src/lib/history-archive/post-delete-sweep.ts'].map(file => readFileSync(file, 'utf8')).join('\n');
  const rule = rules.find(part => part.includes("rule = 'Archive erasure blocked'"));
  const events = [...sources.matchAll(/logEvent\('error',\s*'([^']+)'/g)]
    .map(match => match[1]).filter(event => event.startsWith('history-archive.erasure.'));
  expect(events.length > 0).toBe(true);
  for (const event of events) expect(rule?.includes("'" + event + "'")).toBe(true);
});
