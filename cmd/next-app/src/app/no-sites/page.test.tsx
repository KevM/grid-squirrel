import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mockResolveOAuthClient = vi.fn();
const mockGetCurrentUser = vi.fn();

vi.mock('@/lib/oauth/client-resolver', () => ({
    resolveOAuthClient: (...args: unknown[]) => mockResolveOAuthClient(...args),
}));

vi.mock('@/lib/auth-checks', () => ({
    getCurrentUser: (...args: unknown[]) => mockGetCurrentUser(...args),
}));

import { TRANSITION_COPY } from '@/lib/brand';
import NoSitesPage from './page';

describe('NoSitesPage', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockGetCurrentUser.mockResolvedValue(null);
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it.each(['no-products', 'no-access'])('explains and offers sign-out and delete to a signed-in visitor when the switch is on (%s)', async (reason) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason }) }));
        expect(html).toContain('Your account is already connected to a Tesla account with no energy sites. Sign out to use a different account, or delete this one.');
        expect(html).toContain('action="/logout"');
        expect(html).toContain('href="/account-delete"');
        expect(html).not.toContain('Connect a different Tesla account');
        expect(html).not.toContain('Sign in with another Tesla account');
    });

    it.each(['no-products', 'no-access'])('keeps the sign-in link for a signed-out visitor when the switch is on (%s)', async (reason) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason }) }));
        expect(html).toContain('Sign in with another Tesla account');
        expect(html).not.toContain('Connect a different Tesla account');
        expect(html).not.toContain('already connected to a Tesla account');
    });

    it.each(['no-products', 'no-access'])('keeps the sign-in link when the switch is off, even when signed in (%s)', async (reason) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason }) }));
        expect(html).toContain('Sign in with another Tesla account');
        expect(html).not.toContain('Connect a different Tesla account');
    });

    it.each(['no-products', 'no-access'])('shows the Tesla consent note under the plain sign-in link (%s)', async (reason) => {
        const element = await NoSitesPage({ searchParams: Promise.resolve({ reason }) });
        const html = renderToStaticMarkup(element);
        expect(html).toContain(TRANSITION_COPY.signInNote);
        expect(html).toContain('aria-describedby="tesla-consent-note"');
    });

    it('offers retry without a continuation when a paused login issued no session', async () => {
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason: 'archive-pending' }) }));
        expect(html.includes('Continue to Grid Squirrel')).toBe(false);
    });

    it.each([true, false])('resumes only a validated OAuth request from the pause notice (registered: %s)', async registered => {
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
        mockResolveOAuthClient.mockResolvedValueOnce({ redirectUris: registered ? ['https://client.example/cb'] : [] });
        const callback = '/oauth/authorize?client_id=fixture&redirect_uri=https%3A%2F%2Fclient.example%2Fcb&state=abc';
        const html = renderToStaticMarkup(await NoSitesPage({
            searchParams: Promise.resolve({ reason: 'archive-pending', callback }),
        }));
        const href = registered ? callback.replaceAll('&', '&amp;') : '/';
        expect(html.includes(`href="${href}"`)).toBe(true);
        expect(html.includes('href="/oauth/authorize?')).toBe(registered);
    });

    it('renders switch_account=1 and validated cancel link for /oauth/authorize callback', async () => {
        mockResolveOAuthClient.mockResolvedValueOnce({
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            redirectUris: ['https://claude.ai/cb'],
            clientUri: null,
            kind: 'dcr',
        });

        const callback = '/oauth/authorize?client_id=pwu_client_1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=xyz';
        const element = await NoSitesPage({
            searchParams: Promise.resolve({ reason: 'no-products', callback }),
        });
        const html = renderToStaticMarkup(element);

        expect(html).toContain('Try a different Tesla account');
        expect(html).toContain(`/login?switch_account=1&amp;callback=${encodeURIComponent(callback)}`);
        expect(html).toContain('Cancel and return to app');
        expect(html).toContain('https://claude.ai/cb?error=access_denied&amp;state=xyz');
    });

    it.each(['no-products', 'no-access'])('offers sign-out, not a second Tesla account, on the OAuth branch for a signed-in visitor (%s)', async (reason) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
        mockResolveOAuthClient.mockResolvedValueOnce({
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            redirectUris: ['https://claude.ai/cb'],
            clientUri: null,
            kind: 'dcr',
        });

        const callback = '/oauth/authorize?client_id=pwu_client_1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=xyz';
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason, callback }) }));

        expect(html).not.toContain('Try a different Tesla account');
        expect(html).not.toContain('switch_account=1');
        expect(html).toContain('Your account is already connected to a Tesla account with no energy sites.');
        expect(html).toContain('action="/logout"');
        expect(html).toContain('<input type="hidden" name="next" value="/sign-in?callback=' + encodeURIComponent(callback) + '"');
        expect(html).toContain('href="/account-delete"');
        expect(html).toContain('Cancel and return to app');
        expect(html).toContain('https://claude.ai/cb?error=access_denied&amp;state=xyz');
    });

    it('keeps the plain retry link on the OAuth branch when the switch is off, even when signed in', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        mockGetCurrentUser.mockResolvedValue({ id: 'user-1' });
        mockResolveOAuthClient.mockResolvedValueOnce({
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            redirectUris: ['https://claude.ai/cb'],
            clientUri: null,
            kind: 'dcr',
        });

        const callback = '/oauth/authorize?client_id=pwu_client_1&redirect_uri=https%3A%2F%2Fclaude.ai%2Fcb&state=xyz';
        const html = renderToStaticMarkup(await NoSitesPage({ searchParams: Promise.resolve({ reason: 'no-access', callback }) }));

        expect(html).toContain('Try a different Tesla account');
        expect(html).not.toContain('action="/logout"');
        expect(html).not.toContain('name="next"');
    });

    it('omits cancel link when OAuth client or redirect_uri fails validation', async () => {
        mockResolveOAuthClient.mockResolvedValueOnce({
            clientId: 'pwu_client_1',
            clientName: 'Claude',
            redirectUris: ['https://claude.ai/cb'],
            clientUri: null,
            kind: 'dcr',
        });

        const callback = '/oauth/authorize?client_id=pwu_client_1&redirect_uri=https%3A%2F%2Fevil.example%2Fcb&state=xyz';
        const element = await NoSitesPage({
            searchParams: Promise.resolve({ reason: 'no-products', callback }),
        });
        const html = renderToStaticMarkup(element);

        expect(html).toContain('Try a different Tesla account');
        expect(html).not.toContain('Cancel and return to app');
        expect(html).not.toContain('access_denied');
        expect(html).not.toContain('href="https://evil.example');
    });
});
