// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    notFound: vi.fn(),
    resolveReauthReason: vi.fn(),
    getCurrentUser: vi.fn(),
    getById: vi.fn(),
    host: vi.fn(),
    listPasskeySummaries: vi.fn(),
    getCookie: vi.fn(),
}));
vi.mock('next/navigation', () => ({
    notFound: mocks.notFound,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/headers', () => ({
    headers: async () => ({ get: () => mocks.host() }),
    cookies: async () => ({ get: mocks.getCookie }),
}));
vi.mock('@/lib/accounts/passkey-repo', () => ({ listPasskeySummaries: mocks.listPasskeySummaries }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getById = mocks.getById; } }));

import AccountPage, { metadata } from './page';

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.clearAllMocks();
});

describe('/account', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        mocks.notFound.mockImplementation(() => { throw new Error('NEXT_NOT_FOUND'); });
        mocks.resolveReauthReason.mockResolvedValue(null);
        mocks.getCurrentUser.mockResolvedValue({ id: 'u1' });
        mocks.host.mockReturnValue('app.example.com');
        mocks.listPasskeySummaries.mockResolvedValue([]);
    });

    it('shows the refusal message from the notice cookie', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockImplementation((name: string) => name === 'connect_notice'
            ? { value: JSON.stringify({ reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' }) }
            : undefined);
        render(await AccountPage());
        expect(screen.getByRole('alert').textContent).toContain(
            'This Tesla account is already connected to j•••@example.com. Sign in with that email, or have the owner invite you in the Tesla app.',
        );
    });

    it('shows the no-products wording and ignores an unreadable notice', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'no_energy_products' }) });
        const { unmount } = render(await AccountPage());
        expect(screen.getByRole('alert').textContent).toContain('has no Powerwall or other Tesla Energy site yet');
        unmount();
        mocks.getCookie.mockReturnValue({ value: 'not json' });
        render(await AccountPage());
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows the support copy for an identity conflict', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'identity_conflict' }) });
        render(await AccountPage());
        expect(screen.getByRole('alert').textContent).toContain("We couldn't connect this Tesla account. Contact support for help.");
    });

    it('returns notFound when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await expect(AccountPage()).rejects.toThrow('NEXT_NOT_FOUND');
        expect(mocks.resolveReauthReason).not.toHaveBeenCalled();
    });

    it('does not require a Tesla connection', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, tesla_email: null });
        render(await AccountPage());
        expect(mocks.resolveReauthReason).toHaveBeenCalledWith({ requireTesla: false, requireEmail: false });
    });

    it('offers only email sign-in when signed out', async () => {
        mocks.resolveReauthReason.mockResolvedValue('signed-out');
        render(await AccountPage());
        expect(screen.getByRole('link', { name: 'Sign in with email' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount');
        expect(screen.queryByRole('link', { name: 'Sign in with Tesla' })).toBeNull();
    });

    it('offers only email sign-in when the session expired', async () => {
        mocks.resolveReauthReason.mockResolvedValue('session-expired');
        render(await AccountPage());
        expect(screen.getByRole('link', { name: 'Sign in with email' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount');
        expect(screen.queryByRole('link', { name: 'Sign in with Tesla' })).toBeNull();
        expect(mocks.getById).not.toHaveBeenCalled();
    });

    it('keeps a safe callback for the email change and drops an off-site one', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        const { unmount } = render(await AccountPage({ searchParams: Promise.resolve({ callback: '/site/abc' }) }));
        expect(screen.getByLabelText('Email')).toBeTruthy();
        unmount();
        render(await AccountPage({ searchParams: Promise.resolve({ callback: '//evil.example.com' }) }));
        expect(screen.getByLabelText('Email')).toBeTruthy();
    });

    it('a signed-in Tesla account with no confirmed email sees the Tesla email pre-filled', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: 'tesla-owner@example.com' });
        render(await AccountPage());
        expect(screen.getByText('No confirmed email yet')).toBeTruthy();
        expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('tesla-owner@example.com');
        expect(screen.getByRole('button', { name: 'Email me a confirmation code' })).toBeTruthy();
    });

    it('shows the confirmed email with a change form and a sign out button', async () => {
        mocks.getById.mockResolvedValue({
            id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: 'tesla-owner@example.com',
        });
        render(await AccountPage());
        expect(screen.getByText('owner@example.com')).toBeTruthy();
        expect(screen.getByRole('heading', { name: 'Change email' })).toBeTruthy();
        expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('');
        expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    });

    it('lists passkeys when they are available for the host', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getById.mockResolvedValue({ id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: null });
        mocks.listPasskeySummaries.mockResolvedValue([{ id: 'p1', createdAt: new Date('2026-11-02T12:00:00Z'), lastUsedAt: null }]);
        render(await AccountPage());
        expect(screen.getByRole('heading', { name: 'Passkeys' })).toBeTruthy();
        expect(screen.getByText('Never used')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeTruthy();
    });

    it('shows no passkey section on a host without passkeys', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.host.mockReturnValue('beta.example.com');
        mocks.getById.mockResolvedValue({ id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: null });
        render(await AccountPage());
        expect(screen.queryByRole('heading', { name: 'Passkeys' })).toBeNull();
        expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
    });
});

it('keeps the page out of search indexes', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
});
