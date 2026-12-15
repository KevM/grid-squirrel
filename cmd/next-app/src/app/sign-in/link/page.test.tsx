// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ notFound: vi.fn() }));
vi.mock('next/navigation', () => ({
    notFound: mocks.notFound,
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));

import LinkPage, { metadata } from './page';

const fetchMock = vi.fn(async () => new Response(JSON.stringify({ next: '/account' }), { status: 200 }));

beforeEach(() => {
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubGlobal('fetch', fetchMock);
    mocks.notFound.mockImplementation(() => { throw new Error('NEXT_NOT_FOUND'); });
});

afterEach(() => {
    cleanup();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    fetchMock.mockClear();
});

describe('/sign-in/link', () => {
    it('GET makes no request to verify until the button is pressed', async () => {
        render(await LinkPage({ searchParams: Promise.resolve({ c: 'chal-1', t: 'token-1' }) }));
        expect(screen.getByRole('button', { name: 'Sign in' })).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();

        fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe('/api/auth/email/verify');
        expect(JSON.parse(String(init.body))).toEqual({ challengeId: 'chal-1', token: 'token-1' });
    });

    it('posts to the account change route when p is change', async () => {
        render(await LinkPage({ searchParams: Promise.resolve({ c: 'chal-2', t: 'token-2', p: 'change' }) }));
        expect(screen.getByRole('heading', { name: 'Confirm your new email' })).toBeTruthy();
        expect(screen.queryByRole('button', { name: 'Sign in' })).toBeNull();
        fireEvent.click(screen.getByRole('button', { name: 'Confirm email' }));
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe('/api/account/email/verify');
    });

    it('returns notFound when the switch is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        await expect(LinkPage({ searchParams: Promise.resolve({ c: 'a', t: 'b' }) })).rejects.toThrow('NEXT_NOT_FOUND');
    });
});

it('keeps the page out of search indexes', () => {
    expect(metadata.robots).toEqual({ index: false, follow: false });
});
