import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SignInRequired } from '@/components/auth/SignInRequired';

const m = vi.hoisted(() => ({
    reauth: vi.fn(),
    verifyAccess: vi.fn(),
    getSite: vi.fn(),
    usage: vi.fn().mockResolvedValue([]),
}));

vi.mock('@/lib/reauth', () => ({ resolveReauthReason: m.reauth }));
vi.mock('@/lib/auth-checks', () => ({ verifySiteAccess: m.verifyAccess, getCurrentUser: async () => ({ id: 'u1' }) }));
vi.mock('@/lib/site-repo', () => ({ SiteRepo: class { getSite = m.getSite; } }));
vi.mock('@/lib/energy-repo-factory', () => ({ createEnergyRepo: () => ({ getUsageByTOU: m.usage }) }));
vi.mock('@/features/billing/components/BillSummary', () => ({ BillSummary: () => null }));
vi.mock('@/features/billing/components/BillDateNav', () => ({ BillDateNav: ({ dateRangeLabel }: { dateRangeLabel: string }) => dateRangeLabel }));
vi.mock('@/features/history/components/DataSyncer', () => ({ DataSyncer: () => null }));

import UsagePage from './page';

const props = (searchParams: Record<string, string>) => ({
    params: Promise.resolve({ id: 'abc' }),
    searchParams: Promise.resolve(searchParams),
});

describe('/site/[id]/usage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.reauth.mockResolvedValue(null);
        m.verifyAccess.mockResolvedValue(true);
        m.getSite.mockResolvedValue({ id: 'abc', name: 'Home', timezone: 'UTC', billing_start_day: 1, json: null });
    });

    it.each([
        ['America/Chicago', '2026-03-08', '2026-03-08T06:00Z', '2026-03-09T05:00Z', 'Mar 8, 2026'],
        ['America/Chicago', '2026-11-01', '2026-11-01T05:00Z', '2026-11-02T06:00Z', 'Nov 1, 2026'],
        ['America/Santiago', '2026-09-06', '2026-09-06T04:00Z', '2026-09-07T03:00Z', 'Sep 6, 2026'],
    ])('includes exactly one local day in %s on %s', async (timezone, day, start, end, label) => {
        m.getSite.mockResolvedValue({ id: 'abc', name: 'Home', timezone, billing_start_day: 1 });
        const html = renderToStaticMarkup(await UsagePage(props({ start: day, end: day })));
        expect(m.usage).toHaveBeenCalledWith('abc', new Date(start), new Date(end));
        expect(html).toContain(label);
    });

    it.each(['signed-out', 'session-expired', 'tesla-reconnect'] as const)('shows the %s sign-in screen with the query kept in the callback', async (reason) => {
        m.reauth.mockResolvedValue(reason);
        const tree = await UsagePage(props({ date: '2026-11-01' }));
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason, callbackPath: '/site/abc/usage?date=2026-11-01' } });
        expect(m.verifyAccess).not.toHaveBeenCalled();
    });

    it('renders Access denied for a signed-in viewer without site access', async () => {
        m.verifyAccess.mockResolvedValue(false);
        const html = renderToStaticMarkup(await UsagePage(props({})));
        expect(html).toContain('not authorized for this site');
        expect(html).not.toContain('Sign in with Tesla');
    });
});
