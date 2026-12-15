// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: vi.fn() }),
}));

import { EmailSignInForm } from './EmailSignInForm';

const UNAVAILABLE = "Sign-in isn't available right now. Try again in a minute.";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const verifyCalls = () => fetchMock.mock.calls.filter(([url]) => url === '/api/auth/email/verify');

function startOk() {
    fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : json({}, 500)));
}

async function sendCode() {
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.com' } });
    fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));
    await screen.findByLabelText('Sign-in code');
}

function typeCode(code: string) {
    fireEvent.change(screen.getByLabelText('Sign-in code'), { target: { value: code } });
}

beforeEach(() => {
    fetchMock.mockReset();
    mocks.push.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe('EmailSignInForm verify', () => {
    it('navigates to next when the code is accepted', async () => {
        startOk();
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : json({ next: '/site/1' })));
        render(<EmailSignInForm />);
        await sendCode();
        typeCode('123456');
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
        expect(verifyCalls()[0][1]?.body).toBe(JSON.stringify({ challengeId: 'chal-1', code: '123456' }));
    });

    it('falls back to /account when next is not a same-origin path', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : json({ next: '//evil.example.com' })));
        render(<EmailSignInForm />);
        await sendCode();
        typeCode('123456');
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
    });

    it('shows the bad_secret message', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : json({ error: 'bad_secret' }, 400)));
        render(<EmailSignInForm />);
        await sendCode();
        typeCode('123456');
        expect((await screen.findByRole('alert')).textContent).toBe("That code isn't right. Check it and try again.");
        expect(mocks.push).not.toHaveBeenCalled();
    });

    it('shows the unavailable message and re-enables the buttons when the verify request rejects', async () => {
        fetchMock.mockImplementation(async (url) => {
            if (url === '/api/auth/email/start') return json({ challengeId: 'chal-1' });
            throw new TypeError('Failed to fetch');
        });
        render(<EmailSignInForm />);
        await sendCode();
        typeCode('123456');
        expect((await screen.findByRole('alert')).textContent).toBe(UNAVAILABLE);
        expect(screen.getByRole('button', { name: 'Resend code' }).getAttribute('aria-disabled')).toBeNull();
        expect(screen.getByRole('button', { name: 'Use a different email' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('shows the unavailable message and re-enables the send button when the start request rejects', async () => {
        fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
        render(<EmailSignInForm />);
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));
        expect((await screen.findByRole('alert')).textContent).toBe(UNAVAILABLE);
        expect(screen.getByRole('button', { name: 'Email me a sign-in code' }).getAttribute('aria-disabled')).toBeNull();
    });

    it('ignores a second complete code while a verify is in flight', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : new Promise<Response>(() => {})));
        render(<EmailSignInForm />);
        await sendCode();
        typeCode('12345');
        typeCode('123456');
        typeCode('12345');
        typeCode('123456');
        expect(verifyCalls()).toHaveLength(1);
    });

    it('shows the too-many message when Resend is rate limited', async () => {
        const retryAfter = '2026-12-14T18:30:00.000Z';
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' && fetchMock.mock.calls.length > 1
            ? json({ error: 'retry_later', retryAfter }, 429)
            : json({ challengeId: 'chal-1' })));
        render(<EmailSignInForm />);
        await sendCode();
        fireEvent.click(screen.getByRole('button', { name: 'Resend code' }));
        const time = new Date(retryAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        expect((await screen.findByRole('alert')).textContent).toBe(`Too many codes. Try again after ${time}.`);
    });
});
