// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
    useParams: () => ({}),
    usePathname: () => '/about',
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));
vi.mock('./NewsNotificationIcon', () => ({ NewsNotificationIcon: () => null }));

import { GlobalHeader } from './GlobalHeader';

const stubStatus = (response: () => Response | Promise<Response>) => {
    const fetch = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => response());
    vi.stubGlobal('fetch', fetch);
    return fetch;
};

describe('GlobalHeader account controls', () => {
    afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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
        expect(screen.getAllByRole('link', { name: 'User Profile' }).length).toBeGreaterThan(0);
        expect(screen.getAllByRole('button', { name: 'Logout' }).length).toBeGreaterThan(0);
    });

    it('hides profile and sign-out when signed out', async () => {
        stubStatus(() => Response.json({ error: 'Unauthorized', reason: 'signed-out' }, { status: 401 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')).toBeNull());
        expect(container.querySelector('a[href="/profile"]')).toBeNull();
        expect(container.querySelector('form[action="/logout"]')).toBeNull();
    });

    it('keeps sign-out for an expired session, which still has a cookie to clear', async () => {
        stubStatus(() => Response.json({ error: 'Unauthorized', reason: 'session-expired' }, { status: 401 }));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
        expect(container.querySelector('form[action="/logout"]')).not.toBeNull();
    });

    it('shows the controls if the status check fails', async () => {
        stubStatus(() => Promise.reject(new Error('offline')));
        const { container } = render(<GlobalHeader />);
        await waitFor(() => expect(container.querySelector('nav[aria-label="Main"]')?.className).not.toContain('invisible'));
    });
});
