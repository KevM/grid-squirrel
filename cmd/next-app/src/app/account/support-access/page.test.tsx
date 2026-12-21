// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

it('keeps duplicate names tied to the same dashboard, confirmation and grant endpoint', async () => {
    mocks.sites.mockResolvedValueOnce([{ id: 'west', name: ' Home ' }, { id: 'east', name: 'Home' }]);
    const posts: string[] = [];
    vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
        if (options.method === 'POST') {
            posts.push(url);
            return Response.json({}, { status: 201 });
        }
        return Response.json([]);
    });
    try {
        render(await SupportAccessPage());
        await screen.findAllByText('No active access.');
        for (const [index, site] of ['east', 'west'].entries()) {
            const home = `Home ${index + 1} — Home`;
            const link = screen.getByRole('link', { name: `Check dashboard for ${home}` });
            expect(link.getAttribute('href') === `/site/${site}`).toBe(true);
            fireEvent.change(screen.getAllByLabelText(/ID provided/)[index], { target: { value: 'helper' } });
            fireEvent.change(screen.getAllByLabelText(/Reason for access/)[index], { target: { value: 'History' } });
            fireEvent.click(screen.getAllByText('Review access')[index]);
            expect(screen.queryByText(`Allow support to check archive status for ${home}?`) !== null).toBe(true);
            fireEvent.click(screen.getByText(/Grant read-only/));
            await waitFor(() => expect(screen.queryAllByText(/accepted for delivery/).length).toBe(index + 1));
            expect(posts[index] === `/api/site/${site}/support-access`).toBe(true);
        }
    } finally {
        cleanup();
        vi.unstubAllGlobals();
    }
});
