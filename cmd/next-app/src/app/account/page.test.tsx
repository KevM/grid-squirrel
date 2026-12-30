// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    notFound: vi.fn(),
    loadTeslaConnection: vi.fn(),
    isUserAdmin: vi.fn(),
    getDefaultSiteId: vi.fn(),
    resolveReauthReason: vi.fn(),
    getCurrentUser: vi.fn(),
    getAccountDetails: vi.fn(),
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
vi.mock('@/lib/auth-checks', () => ({
    getCurrentUser: mocks.getCurrentUser, isUserAdmin: mocks.isUserAdmin, getDefaultSiteId: mocks.getDefaultSiteId,
}));
vi.mock('@/lib/accounts/tesla-connection-view', () => ({ loadTeslaConnection: mocks.loadTeslaConnection }));
vi.mock('@/lib/tesla-revoke-url', () => ({ teslaRevokeConsentUrl: () => 'https://example.com/revoke' }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getAccountDetails = mocks.getAccountDetails; } }));

import { BRAND_NAME } from '@/lib/brand';
import AccountPage, { metadata } from './page';

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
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
        mocks.getCookie.mockReturnValue(undefined);
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', created_at: 1700000000000 });
        mocks.getDefaultSiteId.mockResolvedValue(null);
        mocks.isUserAdmin.mockResolvedValue(false);
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'not_connected' });
    });

    it('keeps normal Account visits independent of Tesla when a home is available', async () => {
        mocks.getDefaultSiteId.mockResolvedValue('home');
        render(await AccountPage({}));
        expect(mocks.loadTeslaConnection).not.toHaveBeenCalled();
        expect(screen.getByRole('link', { name: 'Manage energy systems' }).getAttribute('href')).toBe('/account?section=tesla');
        expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
    });

    it('opens Tesla directly without a home, email editor or passkey lookup', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        render(await AccountPage({ searchParams: Promise.resolve({ section: 'tesla' }) }));
        expect(screen.getByRole('heading', { name: 'Tesla Powerwall', level: 1 })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Connect Tesla Powerwall' })).toBeTruthy();
        expect(screen.queryByText('Sign-in email')).toBeNull();
        expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
    });

    it('shows the four sections and account controls even without sites', async () => {
        render(await AccountPage({}));
        const headings = screen.getAllByRole('heading', { name: /^(Account|Energy Systems|Sign-in email|Security|Danger zone)$/ });
        expect(headings.map(node => node.textContent)).toEqual(['Account', 'Energy Systems', 'Sign-in email', 'Security', 'Danger zone']);
        expect(screen.queryByText('Sign-in and email')).toBeNull();
        expect(screen.getByText('Member since')).toBeTruthy();
        expect(screen.queryByText('User ID')).toBeNull();
        expect(screen.queryByText('u1')).toBeNull();
        expect(screen.getByText('This browser')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Sign out' }).closest('form')?.getAttribute('action')).toBe('/logout');
        expect(screen.getByText('All devices')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Sign out everywhere' })).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Delete account…' }).getAttribute('href')).toBe('/account-delete');
        expect(screen.queryByRole('link', { name: 'Admin dashboard' })).toBeNull();
        expect(screen.getByRole('link', { name: 'Connect Tesla Powerwall' }).getAttribute('href')).toBe('/login?callback=%2Faccount');
        expect(screen.queryByText('Reconnect')).toBeNull();
        expect(screen.queryByText('Disconnect')).toBeNull();
    });

    it('shows admin access and connected Tesla details with both controls', async () => {
        mocks.isUserAdmin.mockResolvedValue(true);
        mocks.loadTeslaConnection.mockResolvedValue({
            state: 'connected', fullName: 'Example Owner', email: 'owner@example.com', photoUrl: null, app: 'tesla:gridsquirrel',
        });
        render(await AccountPage({}));
        const admin = screen.getByRole('link', { name: 'Admin dashboard' });
        expect(admin.getAttribute('href')).toBe('/admin');
        expect(screen.getAllByRole('link')[0]).toBe(admin);
        expect(screen.getByText('Example Owner')).toBeTruthy();
        expect(screen.getByText('owner@example.com')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Reconnect' }).getAttribute('href')).toBe('/login?callback=%2Faccount');
        expect(screen.getByRole('button', { name: 'Disconnect' })).toBeTruthy();
    });

    it('marks a fresh reconnect, then keeps only the connected badge', async () => {
        mocks.getDefaultSiteId.mockResolvedValue('home');
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'connected' });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'connected' }) });
        const { rerender } = render(await AccountPage({}));
        const badge = screen.getByRole('button', { name: 'Tesla connection updated' });
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.mouseEnter(badge);
        expect(screen.getByRole('tooltip').textContent).toBe('Tesla connection updated');
        fireEvent.mouseLeave(badge);
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.focus(badge);
        expect(screen.getByRole('tooltip')).toBeTruthy();
        fireEvent.keyDown(document, { key: 'Escape' });
        expect(screen.queryByRole('tooltip')).toBeNull();
        mocks.getCookie.mockReturnValue(undefined);
        rerender(await AccountPage({ searchParams: Promise.resolve({ section: 'tesla' }) }));
        expect(screen.getByRole('button', { name: 'Tesla connected' })).toBeTruthy();
        expect(screen.queryByLabelText(/no energy products/i)).toBeNull();
    });

    it('keeps the status ring aligned to the photo without an inline baseline gap', async () => {
        mocks.loadTeslaConnection.mockResolvedValue({
            state: 'connected', photoUrl: 'https://vehicle-files.prd.usw2.vn.cloud.tesla.com/profile_images/avatar.png',
        });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'connected' }) });
        render(await AccountPage({}));
        const avatar = screen.getByRole('button', { name: 'Tesla connection updated' });
        expect(avatar.querySelector('img')).toBeTruthy();
        expect(avatar.parentElement?.classList.contains('flex')).toBe(true);
    });

    it('shows both the connected badge and optional help when Tesla shared no energy products', async () => {
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'connected' });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'connected_no_products' }) });
        render(await AccountPage({}));
        const help = screen.getByRole('button', { name: /Tesla connection updated.*no energy products/i });
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.click(help);
        expect(screen.getByRole('tooltip').textContent).toContain('ask the owner to invite you');
        fireEvent.click(help);
        expect(screen.queryByRole('tooltip')).toBeNull();
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('distinguishes a refused attempt from the retained connection', async () => {
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'connected' });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'identity_conflict' }) });
        render(await AccountPage({}));
        expect(screen.getByRole('alert').textContent).toContain('Couldn’t connect that Tesla account');
        expect(screen.getByRole('button', { name: 'Tesla connected' })).toBeTruthy();
    });

    it('keeps the revoke link when the refreshed server page offers to connect again', async () => {
        vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ status: 204 }));
        mocks.loadTeslaConnection.mockResolvedValueOnce({
            state: 'connected', fullName: null, email: null, photoUrl: null, app: 'tesla:gridsquirrel',
        });
        const { rerender } = render(await AccountPage({}));
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect' }));
        fireEvent.click(screen.getByRole('button', { name: 'Disconnect Tesla' }));
        await screen.findByText('Tesla disconnected');
        expect(screen.queryByRole('button', { name: 'Disconnect' })).toBeNull();
        rerender(await AccountPage({}));
        expect(screen.getByRole('link', { name: 'Reconnect Tesla' })).toBeTruthy();
        expect(screen.getByRole('link', { name: /Remove Grid Squirrel/ }).getAttribute('href')).toBe('https://example.com/revoke');
    });

    it('keeps a disconnected account distinct from a first connection on a fresh visit', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', tesla_disconnected_at: new Date(), connection_client: 'tesla:pwusage' });
        render(await AccountPage({}));
        expect(screen.getByText('Tesla disconnected')).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Reconnect Tesla' }).getAttribute('href')).toBe('/login?callback=%2Faccount');
        expect(screen.getByRole('link', { name: /Remove Grid Squirrel/ })).toBeTruthy();
    });

    it('offers only reconnect when Tesla is unreachable', async () => {
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'connected' }) });
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'unreachable' });
        render(await AccountPage({}));
        expect(screen.queryByLabelText('Tesla connection updated')).toBeNull();
        expect(screen.getByText("We couldn't reach Tesla.")).toBeTruthy();
        expect(screen.getByRole('link', { name: 'Reconnect' }).getAttribute('href')).toBe('/login?callback=%2Faccount');
        expect(screen.queryByText('Disconnect')).toBeNull();
        expect(screen.queryByText('Connect Tesla Powerwall')).toBeNull();
    });

    it('shows the refusal message from the notice cookie', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockImplementation((name: string) => name === 'connect_notice'
            ? { value: JSON.stringify({ reason: 'owned_by_confirmed_account', maskedEmail: 'j•••@example.com' }) }
            : undefined);
        render(await AccountPage({}));
        expect(screen.getByRole('alert').textContent).toContain(
            'This Tesla account is already connected to j•••@example.com. Sign in with that email, or have the owner invite you in the Tesla app.',
        );
    });

    it('shows the no-products wording and ignores an unreadable notice', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'no_energy_products' }) });
        const { unmount } = render(await AccountPage({}));
        const help = screen.getByRole('button', { name: /Tesla not connected.*no energy products/i });
        expect(screen.queryByRole('tooltip')).toBeNull();
        fireEvent.click(help);
        expect(screen.getByRole('tooltip').textContent).toContain('Tesla shared no energy products');
        unmount();
        mocks.getCookie.mockReturnValue({ value: 'not json' });
        render(await AccountPage({}));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('shows the support copy for an identity conflict', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'identity_conflict' }) });
        render(await AccountPage({}));
        expect(screen.getByRole('alert').textContent).toContain("We couldn't connect this Tesla account. Contact support for help.");
    });

    it('returns notFound when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await expect(AccountPage({})).rejects.toThrow('NEXT_NOT_FOUND');
        expect(mocks.resolveReauthReason).not.toHaveBeenCalled();
    });

    it('does not require a Tesla connection', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, tesla_email: null });
        render(await AccountPage({}));
        expect(mocks.resolveReauthReason).toHaveBeenCalledWith({ requireTesla: false, requireEmail: false });
    });

    it('keeps the Tesla destination through sign-in', async () => {
        mocks.resolveReauthReason.mockResolvedValue('signed-out');
        render(await AccountPage({ searchParams: Promise.resolve({ section: 'tesla' }) }));
        expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount%3Fsection%3Dtesla');
        expect(mocks.loadTeslaConnection).not.toHaveBeenCalled();
    });

    it('offers only email sign-in when signed out', async () => {
        mocks.resolveReauthReason.mockResolvedValue('signed-out');
        render(await AccountPage({}));
        expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount');
        expect(screen.queryByRole('link', { name: 'Sign in with Tesla' })).toBeNull();
    });

    it('offers only email sign-in when the session expired', async () => {
        mocks.resolveReauthReason.mockResolvedValue('session-expired');
        render(await AccountPage({}));
        expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount');
        expect(screen.queryByRole('link', { name: 'Sign in with Tesla' })).toBeNull();
        expect(mocks.getAccountDetails).not.toHaveBeenCalled();
    });

    it('keeps a safe callback for the email change and drops an off-site one', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: null });
        const { unmount } = render(await AccountPage({ searchParams: Promise.resolve({ callback: '/site/abc' }) }));
        expect(screen.getByLabelText('Email')).toBeTruthy();
        unmount();
        render(await AccountPage({ searchParams: Promise.resolve({ callback: '//evil.example.com' }) }));
        expect(screen.queryByLabelText('Email')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Add email' }));
        expect(screen.getByLabelText('Email')).toBeTruthy();
    });

    it('a signed-in Tesla account with no confirmed email sees the Tesla email pre-filled', async () => {
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: null, email_verified_at: null, tesla_email: 'tesla-owner@example.com' });
        render(await AccountPage({}));
        expect(screen.queryByText('No confirmed email yet')).toBeNull();
        expect(screen.getByText('Suggested sign-in email')).toBeTruthy();
        expect(screen.getByText('tesla-owner@example.com')).toBeTruthy();
        expect(screen.queryByLabelText('Email')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }));
        expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('tesla-owner@example.com');
        expect(screen.getByRole('button', { name: 'Email me a confirmation code' })).toBeTruthy();
    });

    it('collapses the editor after the confirmation code succeeds', async () => {
        vi.stubGlobal('fetch', vi.fn()
            .mockResolvedValueOnce(Response.json({ challengeId: 'challenge-1' }))
            .mockResolvedValueOnce(Response.json({ next: '/account' })));
        render(await AccountPage({}));
        fireEvent.click(screen.getByRole('button', { name: 'Add email' }));
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a confirmation code' }));
        fireEvent.change(await screen.findByLabelText('Confirmation code'), { target: { value: '123456' } });
        await screen.findByText('Sign-in email updated.');
        expect(screen.queryByLabelText('Email')).toBeNull();
        expect(screen.queryByLabelText('Confirmation code')).toBeNull();
    });

    it('shows the confirmed email with a change form and a sign out button', async () => {
        mocks.getAccountDetails.mockResolvedValue({
            id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: 'tesla-owner@example.com',
        });
        render(await AccountPage({}));
        expect(screen.getByText('owner@example.com')).toBeTruthy();
        expect(screen.queryByLabelText('Email')).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Change email' }));
        expect((screen.getByLabelText('Email') as HTMLInputElement).value).toBe('');
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.queryByLabelText('Email')).toBeNull();
        expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    });

    it.each([
        ['pwusagebeta.fm.rodeo', 'beta.gridsquirrel.app'],
        ['pwusage.fm.rodeo', 'gridsquirrel.app'],
    ])('keeps reconnect available across %s and %s but only offers passkeys on the launch host', async (legacy, launch) => {
        vi.stubEnv('WEBAUTHN_RP_ID', launch);
        mocks.getCookie.mockReturnValue({ value: JSON.stringify({ reason: 'connected' }) });
        mocks.loadTeslaConnection.mockResolvedValue({ state: 'unreachable' });
        for (const host of [legacy, launch]) {
            mocks.host.mockReturnValue(host);
            const visit = render(await AccountPage({}));
            expect(screen.getByRole('link', { name: 'Reconnect' }).getAttribute('href')).toBe('/login?callback=%2Faccount');
            expect(screen.queryByRole('link', { name: 'Admin dashboard' })).toBeNull();
            const offer = screen.queryByRole('button', { name: 'Add a passkey' });
            expect(offer !== null).toBe(host === launch);
            expect(mocks.listPasskeySummaries).toHaveBeenCalledTimes(host === launch ? 1 : 0);
            visit.unmount();
        }
    });

    it('shows one passkey prompt and explains global sign-out before confirming', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        render(await AccountPage({}));
        expect(screen.queryByText('No passkeys yet.')).toBeNull();
        expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeTruthy();
        expect(screen.getByText(/Face ID/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Sign out everywhere' }));
        expect(screen.getByText(/including this one/)).toBeTruthy();
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
        expect(screen.getByText('All devices')).toBeTruthy();
    });

    it('lists passkeys when they are available for the host', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: null });
        mocks.listPasskeySummaries.mockResolvedValue([{ id: 'p1', createdAt: new Date('2026-11-02T12:00:00Z'), lastUsedAt: null }]);
        render(await AccountPage({}));
        expect(screen.getByRole('heading', { name: 'Passkeys' })).toBeTruthy();
        expect(screen.getByText('Never used')).toBeTruthy();
        expect(screen.queryByText(/Face ID/)).toBeNull();
        expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeTruthy();
    });

    it('shows no passkey section on a host without passkeys', async () => {
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.host.mockReturnValue('beta.example.com');
        mocks.getAccountDetails.mockResolvedValue({ id: 'u1', email: 'owner@example.com', email_verified_at: new Date(), tesla_email: null });
        render(await AccountPage({}));
        expect(screen.queryByRole('heading', { name: 'Passkeys' })).toBeNull();
        expect(mocks.listPasskeySummaries).not.toHaveBeenCalled();
    });
});

it('keeps the page out of search indexes', () => {
    expect(metadata.title).toBe(`Account | ${BRAND_NAME}`);
    expect(metadata.robots).toEqual({ index: false, follow: false });
});
