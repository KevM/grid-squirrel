import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, expect, it, vi } from 'vitest';
import SupportHistoryPage from './page';

const mocks = vi.hoisted(() => ({ user: vi.fn(), gate: vi.fn(), history: vi.fn() }));
vi.mock('@/lib/accounts/accounts-flag', () => ({ accountsSignInEnabled: () => true }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.user }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.gate }));
vi.mock('@/lib/support-access/audit', () => ({ supportHistory: mocks.history }));
vi.mock('@/lib/observability', () => ({ observePage: (_: string, handler: unknown) => handler, logEvent: vi.fn() }));
vi.mock('@/components/auth/SignInRequired', () => ({ SignInRequired: () => 'Sign in' }));
vi.mock('@/components/ui/PageHeader', () => ({ PageHeader: () => 'Support access history' }));

beforeEach(() => {
    vi.resetAllMocks();
    mocks.user.mockResolvedValue({ id: 'signed-in' });
});

it('does not load history when signed out', async () => {
    mocks.gate.mockResolvedValue('signed-out');
    expect(renderToStaticMarkup(await SupportHistoryPage())).toContain('Sign in');
    expect(mocks.history).not.toHaveBeenCalled();
});

it('shows only customer fields and escapes the reason', async () => {
    mocks.history.mockResolvedValue([{
        home: 'Lake home', started: new Date(0), ended: new Date(60000),
        categories: ['Energy', 'Rates'], reason: '<chart>', adminId: 'internal',
    }]);
    const page = renderToStaticMarkup(await SupportHistoryPage());
    expect(mocks.history).toHaveBeenCalledWith('signed-in');
    for (const label of ['Lake home', '00:00:00', '00:01:00', 'Energy, Rates', '&lt;chart&gt;']) {
        expect(page.includes(label)).toBe(true);
    }
    expect(page.includes('internal')).toBe(false);
});

it('distinguishes unavailable history from empty history', async () => {
    mocks.history.mockRejectedValueOnce(new Error('synthetic')).mockResolvedValueOnce([]);
    const page = renderToStaticMarkup(await SupportHistoryPage());
    expect(page.includes('role="alert"')).toBe(true);
    expect(page.includes('synthetic')).toBe(false);
    expect(renderToStaticMarkup(await SupportHistoryPage()).includes('No support access')).toBe(true);
});
