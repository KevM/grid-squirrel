// @vitest-environment happy-dom

import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ notFound: vi.fn(), host: vi.fn(), preferred: false, signedIn: false, signedOut: false }));
vi.mock('next/headers', () => ({ cookies: async () => new Map([
    ['passkey_preferred', { value: String(mocks.preferred) }],
    ['passkey_signed_out', { value: String(mocks.signedOut) }],
]), headers: async () => ({ get: () => mocks.host() }) }));
vi.mock('@/lib/auth-checks', () => ({ hasValidSession: async () => mocks.signedIn }));
vi.mock('next/navigation', () => ({
    notFound: mocks.notFound,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import SignInPage from './page';

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    mocks.signedOut = false;
    mocks.preferred = false;
    mocks.signedIn = false;
    mocks.notFound.mockReset();
});

describe('/sign-in', () => {
    beforeEach(() => {
        mocks.notFound.mockImplementation(() => { throw new Error('NEXT_NOT_FOUND'); });
        mocks.host.mockReturnValue('app.example.com');
    });

    it('returns notFound when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await expect(SignInPage({ searchParams: Promise.resolve({}) })).rejects.toThrow('NEXT_NOT_FOUND');
        expect(mocks.notFound).toHaveBeenCalled();
    });

    it('shows the quota message with the time when the first send is rate limited', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        const retryAfter = '2026-12-14T18:30:00.000Z';
        vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'retry_later', reason: 'quota', retryAfter }), { status: 429 })));

        render(await SignInPage({ searchParams: Promise.resolve({ email: '' }) }));
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));

        const time = new Date(retryAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        await waitFor(() => {
            expect(screen.getByRole('alert').textContent).toBe(`We couldn't send your email right now. Try again after ${time}.`);
        });
    });

    it.each([
        { email: '', signedIn: false, expected: true },
        { email: '', method: 'email', signedIn: false, expected: false },
        { email: '', signedIn: false, signedOut: true, expected: false },
        { email: 'someone@example.com', signedIn: false, expected: false },
        { email: '', signedIn: true, expected: false },
    ])('limits automatic prompts to a signed-out return without a prefilled email ($expected)', async ({ email, signedIn, expected, signedOut, method }) => {
        mocks.signedOut = !!signedOut;
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.preferred = true;
        mocks.signedIn = signedIn;
        const page = await SignInPage({ searchParams: Promise.resolve({ email, method }) });
        expect(page.props.children.props.children[1].props.autoPrompt).toBe(expected);
    });

    it('consumes only the temporary sign-out marker on landing', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        mocks.preferred = mocks.signedOut = true;
        document.cookie = 'passkey_signed_out=true; Path=/';
        document.cookie = 'passkey_preferred=true; Path=/';
        render(await SignInPage({ searchParams: Promise.resolve({}) }));
        expect(document.cookie).not.toContain('passkey_signed_out=true');
        expect(document.cookie).toContain('passkey_preferred=true');
        document.cookie = 'passkey_preferred=; Max-Age=0; Path=/';
    });

    it('decides passkey availability on the server from the host', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        render(await SignInPage({ searchParams: Promise.resolve({}) }));
        expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('username webauthn');
        cleanup();

        mocks.host.mockReturnValue('beta.example.com');
        render(await SignInPage({ searchParams: Promise.resolve({}) }));
        expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email');
    });
});
