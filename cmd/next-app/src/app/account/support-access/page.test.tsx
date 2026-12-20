import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import SupportAccessPage from './page';

const mocks = vi.hoisted(() => ({ sites: vi.fn(), gate: vi.fn() }));
vi.mock('@/lib/accounts/accounts-flag', () => ({ accountsSignInEnabled: () => true }));
vi.mock('@/lib/auth-checks', () => ({ getAuthorizedSites: mocks.sites }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.gate }));
vi.mock('@/lib/observability', () => ({ observePage: (_: string, handler: unknown) => handler }));
vi.mock('@/components/auth/SignInRequired', () => ({ SignInRequired: () => 'Sign in' }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => 'Support access' }));

beforeEach(() => { vi.resetAllMocks(); });

it('checks the session before looking up homes', async () => {
    mocks.gate.mockResolvedValue('signed-out');
    expect(renderToStaticMarkup(await SupportAccessPage())).toContain('Sign in');
    expect(mocks.sites).not.toHaveBeenCalled();
});

it('links to personal history and offers controls only for current homes', async () => {
    mocks.sites.mockResolvedValueOnce([]).mockResolvedValueOnce([{ id: 'lake', name: 'Lake home' }]);
    const empty = renderToStaticMarkup(await SupportAccessPage());
    expect(empty).toContain('/account/support-history');
    expect(empty).not.toContain('Review access');
    const page = renderToStaticMarkup(await SupportAccessPage());
    expect(page).toContain('Lake home');
    expect(page).toContain('Review access');
});

it('labels an unnamed home without displaying its internal ID', async () => {
    mocks.sites.mockResolvedValueOnce([{ id: 'internal-site', name: '' }]);
    const page = renderToStaticMarkup(await SupportAccessPage());
    expect(page.includes('Your home')).toBe(true);
    expect(page.includes('internal-site')).toBe(false);
});
