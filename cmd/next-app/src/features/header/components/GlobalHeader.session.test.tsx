// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ pathname: '/about' }));
vi.mock('next/navigation', () => ({
    useParams: () => ({}),
    usePathname: () => nav.pathname,
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../use-header-news', () => ({ useHeaderNews: () => ({ hasNew: false, markRead: vi.fn() }) }));

import { GlobalHeader } from './GlobalHeader';

const stubStatus = (response: () => Response | Promise<Response>) => {
    const fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => response());
    vi.stubGlobal('fetch', fetch);
    return fetch;
};

describe('GlobalHeader account controls', () => {
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); nav.pathname = '/about'; });

    it('asks the server once whether there is a session', async () => {
        const fetch = stubStatus(() => new Response(null, { status: 204 }));
        render(<GlobalHeader />);
        await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
        expect(fetch.mock.calls[0]?.[0]).toBe('/api/auth/status');
    });

    it('keeps the controls invisible until the answer arrives', () => {
        stubStatus(() => new Promise<Response>(() => undefined));
        const { container } = render(<GlobalHeader />);
        expect(container.querySelector('nav[aria-label="Main"]')?.className).toContain('invisible');
    });

    it('shows profile and sign-out when signed in', async () => {
        stubStatus(() => new Response(null, { status: 204 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
        expect(screen.getAllByRole('link', { name: 'Account' }).map(link => link.getAttribute('href'))).toContain('/account');
        expect(screen.getAllByRole('button', { name: 'Logout' }).length).toBeGreaterThan(0);
    });

    it('hides both development guide links for ordinary members', async () => {
        stubStatus(() => new Response(null, { status: 204 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav')?.className).not.toContain('invisible'));
        expect(container.querySelector('a[href="/styleguide"]')).toBeNull();
    });

    it('shows the guide in both menus after admin confirmation', async () => {
        stubStatus(() => new Response(null, { status: 204, headers: { 'X-Style-Guide': 'on' } }));
        const { container } = render(<GlobalHeader />);
        expect(container.querySelector('a[href="/styleguide"]')).toBeNull();
        await waitFor(() => expect(container.querySelectorAll('a[href="/styleguide"]')).toHaveLength(2));
    });

    it.each([true, false])('rechecks development guide access after switching accounts (admin first=%s)', async adminFirst => {
        vi.stubEnv('NODE_ENV', 'development');
        let admin = adminFirst;
        const fetch = stubStatus(() => new Response(null, {
            status: 204, headers: admin ? { 'X-Style-Guide': 'on' } : {},
        }));
        const { container, rerender } = render(<GlobalHeader />);
        const links = () => container.querySelectorAll('a[href="/styleguide"]');
        await waitFor(() => expect(container.querySelector('nav')?.className).not.toContain('invisible'));
        expect(links()).toHaveLength(adminFirst ? 2 : 0);

        nav.pathname = '/';
        rerender(<GlobalHeader />);
        admin = !adminFirst;
        nav.pathname = '/products';
        rerender(<GlobalHeader />);
        expect(links()).toHaveLength(0);
        await waitFor(() => expect(fetch).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(links()).toHaveLength(admin ? 2 : 0));
    });

    it('hides profile and sign-out when signed out', async () => {
        stubStatus(() => Response.json({ error: 'Unauthorized', reason: 'signed-out' }, { status: 401 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')).toBeNull());
        expect(container.querySelector('a[href="/account"]')).toBeNull();
        expect(container.querySelector('form[action="/logout"]')).toBeNull();
    });

    it('keeps sign-out for an expired session, which still has a cookie to clear', async () => {
        stubStatus(() => Response.json({ error: 'Unauthorized', reason: 'session-expired' }, { status: 401 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
        expect(container.querySelector('form[action="/logout"]')).not.toBeNull();
    });

    it('checks again after a client-side navigation that follows sign-in', async () => {
        let signedIn = false;
        const fetch = stubStatus(() => signedIn
            ? new Response(null, { status: 204 })
            : Response.json({ error: 'Unauthorized', reason: 'signed-out' }, { status: 401 }));
        nav.pathname = '/sign-in';
        const { container, rerender } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')).toBeNull());

        signedIn = true;
        nav.pathname = '/account';
        rerender(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('a[href="/account"]')).not.toBeNull());
        expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('does not check again on navigation once signed in', async () => {
        const fetch = stubStatus(() => new Response(null, { status: 204 }));
        const { container, rerender } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
        nav.pathname = '/products';
        rerender(<GlobalHeader />);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(fetch).toHaveBeenCalledTimes(1);
    });

    it('shows the controls if the status check fails', async () => {
        stubStatus(() => Promise.reject(new Error('offline')));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
    });
});
