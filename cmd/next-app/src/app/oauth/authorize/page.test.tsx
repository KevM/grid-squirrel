// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReauthReason } from '@/lib/reauth-reason';

const h = vi.hoisted(() => ({
    reason: vi.fn<() => Promise<ReauthReason | null>>(),
    user: vi.fn<() => Promise<{ id: string } | null>>(),
    redirect: vi.fn(),
}));

vi.mock('next/headers', () => ({ headers: async () => ({ get: (name: string) => (name === 'host' ? 'app.example.com' : null) }) }));
vi.mock('next/navigation', () => ({ redirect: h.redirect, useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }) }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: h.reason }));
vi.mock('@/lib/auth-checks', () => ({
    getCurrentUser: h.user,
    getAuthorizedSites: async () => [{ id: 's1', name: 'Home' }],
}));
vi.mock('@/lib/oauth/client-resolver', () => ({
    resolveOAuthClient: async () => ({
        clientId: 'client-1',
        clientName: 'Example Assistant',
        redirectUris: ['https://client.example.org/callback'],
    }),
}));

import OAuthAuthorizePage from './page';

const params = {
    response_type: 'code',
    client_id: 'client-1',
    redirect_uri: 'https://client.example.org/callback',
    code_challenge: 'a'.repeat(43),
    code_challenge_method: 'S256',
    resource: 'https://app.example.com/api/mcp',
    scope: 'billing:read',
};
const authorizePath = () => `/oauth/authorize?${new URLSearchParams(params).toString()}`;
const renderPage = async () => render(await OAuthAuthorizePage({ searchParams: Promise.resolve(params) }));

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

describe('/oauth/authorize sign-in', () => {
    beforeEach(() => {
        h.user.mockResolvedValue(null);
        h.reason.mockResolvedValue('signed-out');
    });

    it('offers account sign-in when the switch is on and the visitor is signed out', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        await renderPage();

        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect to Grid Squirrel');
        expect(screen.getByText('Sign in to connect Example Assistant')).toBeTruthy();
        const link = screen.getByRole('link', { name: 'Sign in' });
        expect(link.getAttribute('href')).toBe(`/sign-in?callback=${encodeURIComponent(authorizePath())}`);
        expect(document.querySelector('a[href^="/login"]')).toBeNull();
    });

    it('also uses the account sign-in card for an expired session', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        h.reason.mockResolvedValue('session-expired');
        await renderPage();

        expect(document.querySelector('a[href^="/sign-in?callback="]')).not.toBeNull();
    });

    it('shows the account sign-in card, never Tesla, when the user vanishes after the gate check', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        h.reason.mockResolvedValue(null);
        await renderPage();

        expect(document.querySelector('a[href^="/sign-in?callback="]')).not.toBeNull();
        expect(document.querySelector('a[href^="/login"]')).toBeNull();
    });

    it('asks for a confirmed email when the account has none', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        h.user.mockResolvedValue({ id: 'u1' });
        h.reason.mockResolvedValue('email-unconfirmed');
        await renderPage();

        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Confirm your email');
        expect(document.body.innerHTML).toContain(encodeURIComponent(authorizePath()));
    });

    it('asks to connect Tesla when the account has none', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        h.user.mockResolvedValue({ id: 'u1' });
        h.reason.mockResolvedValue('tesla-connect');
        await renderPage();

        expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Connect Tesla');
    });

    it('keeps Continue with Tesla when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await renderPage();

        const link = screen.getByRole('link', { name: 'Continue with Tesla' });
        expect(link.getAttribute('href')).toBe(`/login?callback=${encodeURIComponent(authorizePath())}`);
        expect(h.reason).not.toHaveBeenCalled();
    });
});
