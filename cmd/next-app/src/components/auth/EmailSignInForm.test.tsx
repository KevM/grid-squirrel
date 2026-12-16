// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: mocks.push, replace: vi.fn(), refresh: mocks.refresh }),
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

function typeCode(code: string, label = 'Sign-in code') {
    fireEvent.change(screen.getByLabelText(label), { target: { value: code } });
}

beforeEach(() => {
    fetchMock.mockReset();
    mocks.push.mockReset();
    mocks.refresh.mockReset();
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

    it('puts the code field in a form whose Sign in button verifies a full code (iOS Safari autofill needs the form)', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' ? json({ challengeId: 'chal-1' }) : json({ next: '/site/1' })));
        render(<EmailSignInForm />);
        await sendCode();
        const field = screen.getByLabelText('Sign-in code');
        expect(field.closest('form')).not.toBeNull();
        typeCode('12345');
        fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
        expect(verifyCalls()).toHaveLength(0);
        typeCode('123456');
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
        expect(verifyCalls()).toHaveLength(1);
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
        expect((screen.getByLabelText('Sign-in code') as HTMLInputElement).value).toBe('');
        fetchMock.mockResolvedValueOnce(json({ next: '/account' }));
        typeCode('123456');
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(verifyCalls()).toHaveLength(2);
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

    it('shows the too-many message when the app limits resend requests', async () => {
        const retryAfter = '2026-12-14T18:30:00.000Z';
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' && fetchMock.mock.calls.length > 1
            ? json({ error: 'retry_later', reason: 'rate_limited', retryAfter }, 429)
            : json({ challengeId: 'chal-1' })));
        render(<EmailSignInForm />);
        await sendCode();
        fireEvent.click(screen.getByRole('button', { name: 'Resend code' }));
        const time = new Date(retryAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        expect((await screen.findByRole('alert')).textContent).toBe(`Too many codes. Try again after ${time}.`);
    });
});

describe('EmailSignInForm quota', () => {
    it.each([['first send', false], ['resend', true]])('shows the quota message on a %s when the provider quota is hit', async (_name, resend) => {
        const retryAfter = '2026-12-14T18:30:00.000Z';
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/email/start' && (!resend || fetchMock.mock.calls.length > 1)
            ? json({ error: 'retry_later', reason: 'quota', retryAfter }, 429)
            : json({ challengeId: 'chal-1' })));
        render(<EmailSignInForm />);
        if (resend) {
            await sendCode();
            fireEvent.click(screen.getByRole('button', { name: 'Resend code' }));
        } else {
            fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'person@example.com' } });
            fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));
        }
        const time = new Date(retryAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        expect((await screen.findByRole('alert')).textContent).toBe(`We couldn't send your email right now. Try again after ${time}.`);
    });
});

describe('EmailSignInForm purpose="email_change"', () => {
    it('uses the account routes, confirmation copy, and refreshes on success', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/account/email' ? json({ challengeId: 'chal-2' }) : json({ next: '/account' })));
        render(<EmailSignInForm purpose="email_change" />);

        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a confirmation code' }));
        await screen.findByLabelText('Confirmation code');
        expect(screen.getByText(/We sent a confirmation code to new@example.com/)).toBeTruthy();

        const [startUrl, startInit] = fetchMock.mock.calls[0];
        expect(startUrl).toBe('/api/account/email');
        expect(startInit?.body).toBe(JSON.stringify({ email: 'new@example.com' }));

        const status = screen.getByRole('status');
        expect(status.textContent).toBe('');
        typeCode('123456', 'Confirmation code');
        const email = await screen.findByLabelText('Email') as HTMLInputElement;
        expect(email.value).toBe('');
        expect(screen.queryByLabelText('Confirmation code')).toBeNull();
        expect(screen.getByRole('button', { name: 'Email me a confirmation code' }).getAttribute('aria-disabled')).toBeNull();
        expect(mocks.push).not.toHaveBeenCalled();
        const [verifyUrl, verifyInit] = fetchMock.mock.calls[1];
        expect(verifyUrl).toBe('/api/account/email/verify');
        expect(verifyInit?.body).toBe(JSON.stringify({ challengeId: 'chal-2', code: '123456' }));
        expect(mocks.refresh).toHaveBeenCalled();
        expect(status.textContent).toBe('Sign-in email updated.');
        fireEvent.change(email, { target: { value: 'different@example.com' } });
        expect(status.textContent).toBe('');
        expect(fetchMock.mock.calls.some(([url]) => String(url).startsWith('/api/auth/'))).toBe(false);
    });

    it('with a callback, sends it on verify and navigates to the returned next', async () => {
        fetchMock.mockImplementation(async (url) => (url === '/api/account/email' ? json({ challengeId: 'chal-3' }) : json({ next: '/site/abc' })));
        render(<EmailSignInForm purpose="email_change" callback="/site/abc" />);
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'new@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a confirmation code' }));
        await screen.findByLabelText('Confirmation code');
        typeCode('123456', 'Confirmation code');
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/abc'));
        expect(fetchMock.mock.calls[0][1]?.body).toBe(JSON.stringify({ email: 'new@example.com', callback: '/site/abc' }));
        expect(fetchMock.mock.calls[1][1]?.body).toBe(JSON.stringify({ challengeId: 'chal-3', code: '123456', callback: '/site/abc' }));
    });
});
