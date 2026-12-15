// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    notFound: vi.fn(),
    resolveReauthReason: vi.fn(),
    getCurrentUser: vi.fn(),
    getById: vi.fn(),
}));
vi.mock('next/navigation', () => ({
    notFound: mocks.notFound,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));
vi.mock('@/lib/auth-checks', () => ({ getCurrentUser: mocks.getCurrentUser }));
vi.mock('@/lib/user-repo', () => ({ UserRepo: class { getById = mocks.getById; } }));

import AccountPage from './page';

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
    });

    it('returns notFound when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await expect(AccountPage()).rejects.toThrow('NEXT_NOT_FOUND');
        expect(mocks.resolveReauthReason).not.toHaveBeenCalled();
    });

    it('does not require a Tesla connection', async () => {
        mocks.getById.mockResolvedValue({ id: 'u1', email: null, tesla_email: null });
        render(await AccountPage());
        expect(mocks.resolveReauthReason).toHaveBeenCalledWith({ requireTesla: false });
    });

    it('asks a signed-out visitor to sign in', async () => {
        mocks.resolveReauthReason.mockResolvedValue('signed-out');
        render(await AccountPage());
        expect(screen.getByText('Sign in to continue')).toBeTruthy();
        expect(mocks.getById).not.toHaveBeenCalled();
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
});
