// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    notFound: vi.fn(),
    resolveReauthReason: vi.fn(),
    host: vi.fn(),
    push: vi.fn(),
    startRegistration: vi.fn(),
}));
vi.mock('next/navigation', () => ({
    notFound: mocks.notFound,
    useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock('next/headers', () => ({ headers: async () => ({ get: () => mocks.host() }) }));
vi.mock('@/lib/reauth', () => ({ resolveReauthReason: mocks.resolveReauthReason }));
vi.mock('@simplewebauthn/browser', () => ({ startRegistration: mocks.startRegistration, startAuthentication: vi.fn() }));

import PasskeyOfferPage, { metadata } from './page';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const search = (next?: string) => Promise.resolve(next === undefined ? {} : { next });

beforeEach(() => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
    mocks.host.mockReturnValue('app.example.com');
    mocks.notFound.mockImplementation(() => { throw new Error('NEXT_NOT_FOUND'); });
    mocks.resolveReauthReason.mockResolvedValue(null);
    mocks.push.mockReset();
    fetchMock.mockReset();
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
});

describe('/account/passkey-offer', () => {
    it('is not found on a host without passkeys', async () => {
        mocks.host.mockReturnValue('beta.example.com');
        await expect(PasskeyOfferPage({ searchParams: search() })).rejects.toThrow('NEXT_NOT_FOUND');
    });

    it.each(['signed-out', 'session-expired'])('offers both sign-in methods when %s', async reason => {
        mocks.resolveReauthReason.mockResolvedValue(reason);
        render(await PasskeyOfferPage({ searchParams: search() }));
        expect(screen.getByRole('link', { name: 'Sign in with email' }).getAttribute('href')).toBe('/sign-in?callback=%2Faccount');
        // Signed out, email is the way in; an expired session can still use Tesla.
        const tesla = screen.queryByRole('link', { name: 'Sign in with Tesla' });
        if (reason === 'signed-out') expect(tesla).toBeNull();
        else expect(tesla?.getAttribute('href')).toBe('/login?callback=%2Faccount');
    });

    it('offers a passkey with both answers reachable by keyboard', async () => {
        render(await PasskeyOfferPage({ searchParams: search('/site/1') }));
        expect(screen.getByRole('heading', { name: 'Use Face ID or Touch ID next time?' })).toBeTruthy();
        for (const name of ['Add a passkey', 'Not now']) {
            expect(screen.getByRole('button', { name }).getAttribute('tabindex')).toBe('0');
        }
    });

    it('Not now remembers the answer for this device and continues', async () => {
        render(await PasskeyOfferPage({ searchParams: search('/site/1') }));
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
        expect(fetchMock).toHaveBeenCalledWith('/api/account/passkey-offer-seen', expect.objectContaining({ method: 'POST' }));
    });

    it('Add a passkey registers, remembers the answer and continues', async () => {
        mocks.startRegistration.mockResolvedValue({ id: 'new' });
        fetchMock.mockImplementation(async (url) => {
            if (url === '/api/account/passkeys/registration-options') return json({ challenge: 'c' });
            if (url === '/api/account/passkeys/registration') return json({ id: 'p', createdAt: 'x' });
            return new Response(null, { status: 204 });
        });
        render(await PasskeyOfferPage({ searchParams: search('/site/1') }));
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
        expect(fetchMock.mock.calls.map(([url]) => url)).toContain('/api/account/passkey-offer-seen');
    });

    it('stays on the offer and explains when registration fails', async () => {
        mocks.startRegistration.mockRejectedValue(new Error('boom'));
        fetchMock.mockImplementation(async () => json({ challenge: 'c' }));
        render(await PasskeyOfferPage({ searchParams: search() }));
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe("That passkey didn't work. Try again or sign in with email.");
        expect(mocks.push).not.toHaveBeenCalled();
    });

    it('sends an unsafe next to /account', async () => {
        render(await PasskeyOfferPage({ searchParams: search('//evil.example.net') }));
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
    });

    it('sends a backslash next to /account', async () => {
        render(await PasskeyOfferPage({ searchParams: search('/\\evil.example.net') }));
        fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
    });
});

it('keeps the page out of search indexes', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
});
