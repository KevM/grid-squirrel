// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    push: vi.fn(),
    replace: vi.fn(),
    refresh: vi.fn(),
    startAuthentication: vi.fn(),
    supports: vi.fn(),
    supportsAutofill: vi.fn(),
    cancelCeremony: vi.fn(),
}));
vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: mocks.push, replace: mocks.replace, refresh: mocks.refresh }),
}));
vi.mock('@simplewebauthn/browser', () => ({
    startAuthentication: mocks.startAuthentication,
    startRegistration: vi.fn(),
    browserSupportsWebAuthn: mocks.supports,
    browserSupportsWebAuthnAutofill: mocks.supportsAutofill,
    WebAuthnAbortService: { cancelCeremony: mocks.cancelCeremony },
}));

import { WelcomeSignIn } from './PasskeySignIn';
import { EmailSignInForm } from './EmailSignInForm';

const FAILED = "That passkey didn't work. Try again or sign in with email.";
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();
const OPTIONS = { challenge: 'c', rpId: 'app.example.com' };
const ASSERTION = { id: 'cred', response: {}, type: 'public-key' };

function domError(name: string): Error {
    const error = new Error(name);
    error.name = name;
    return error;
}

function serverOk() {
    fetchMock.mockImplementation(async (url) => {
        if (url === '/api/auth/passkey/options') return json(OPTIONS);
        if (url === '/api/auth/passkey/verify') return json({ next: '/account' });
        return json({}, 500);
    });
}

beforeEach(() => {
    fetchMock.mockReset();
    Object.values(mocks).forEach(mock => mock.mockReset());
    mocks.supports.mockReturnValue(true);
    mocks.supportsAutofill.mockResolvedValue(true);
    mocks.startAuthentication.mockResolvedValue(ASSERTION);
    const held = new Set<string>();
    const request = vi.fn(async (name: string, options: LockOptions, run: (lock: object | null) => Promise<boolean>) => {
        expect(options.ifAvailable).toBe(true);
        if (held.has(name)) return run(null);
        held.add(name);
        try { return await run({}); } finally { held.delete(name); }
    });
    vi.stubGlobal('navigator', { locks: { request } });
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    document.cookie = 'passkey_preferred=; Max-Age=0; Path=/';
    cleanup();
    vi.unstubAllGlobals();
});

describe('passkey sign-in', () => {
    it.each([true, false])('places the preferred method first on the welcome card (passkey %s)', async preferred => {
        const view = render(<WelcomeSignIn preferred={preferred} />);
        await screen.findByRole('button', { name: 'Sign in with a passkey' });
        const first = view.container.querySelector('button, a');
        expect(first?.textContent).toBe(preferred ? 'Sign in with a passkey' : 'Sign in with email');
        expect(first?.closest('a')?.querySelector('span') ?? first).toHaveProperty('className', expect.stringContaining('bg-primary'));
    });

    it.each([true, false])('restores email after stalled options (automatic %s)', async automatic => {
        const controller = new AbortController();
        const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
        try {
            if (automatic) document.cookie = 'passkey_preferred=true; Path=/';
            fetchMock.mockImplementationOnce((_url, init) => new Promise((_resolve, reject) => {
                init?.signal?.addEventListener('abort', () => reject(domError('AbortError')));
            }));
            render(<EmailSignInForm passkeysAvailable autoPrompt={automatic} />);
            await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
            if (!automatic) fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
            expect(timeout).toHaveBeenCalledWith(15000);
            controller.abort();
            await screen.findByRole('alert');
            expect(screen.getByLabelText('Email').hasAttribute('readonly')).toBe(false);
            expect(document.cookie).not.toContain('passkey_preferred=true');
        } finally {
            timeout.mockRestore();
        }
    });

    it('offers both paths directly on the welcome card without opening a sheet on logout', async () => {
        serverOk();
        document.cookie = 'passkey_preferred=true; Path=/';
        render(<WelcomeSignIn preferred />);
        const button = await screen.findByRole('button', { name: 'Sign in with a passkey' });
        expect(screen.getByRole('link', { name: 'Sign in with email' }).getAttribute('href')).toBe('/sign-in?method=email&callback=%2F');
        expect(fetchMock).not.toHaveBeenCalled();
        fireEvent.click(button);
        await waitFor(() => expect(mocks.refresh).toHaveBeenCalledTimes(1));
        expect(mocks.startAuthentication).toHaveBeenCalledExactlyOnceWith({ optionsJSON: OPTIONS, useBrowserAutofill: false });
    });

    it('only one restored tab requests a challenge while the automatic sheet is open', async () => {
        serverOk();
        document.cookie = 'passkey_preferred=true; Path=/';
        let release!: () => void;
        mocks.startAuthentication.mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(ASSERTION); }));
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalled());
        expect(navigator.locks.request).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        release();
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
    });

    it('keeps a rearmed preference when a restored tab finds a current session', async () => {
        document.cookie = 'passkey_preferred=true; Path=/';
        fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(document.cookie).toContain('passkey_preferred=true');
        expect(mocks.startAuthentication).not.toHaveBeenCalled();
        expect(screen.getByLabelText('Email').hasAttribute('disabled')).toBe(false);
    });

    it('gives concurrent autofill tabs independent challenges and verifies the second tab', async () => {
        serverOk();
        mocks.startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(1));
        render(<EmailSignInForm passkeysAvailable callback="/site/2" />);
        await waitFor(() => expect(mocks.push).toHaveBeenCalledExactlyOnceWith('/site/2'));
        const headers = fetchMock.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-passkey-autofill'));
        expect(headers).toEqual(['0', '1', '1']);
    });

    it('keeps the manual button usable when all four autofill slots are occupied', async () => {
        serverOk();
        for (let i = 0; i < 4; i++) {
            mocks.startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
            render(<EmailSignInForm passkeysAvailable />);
        }
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(4));
        render(<EmailSignInForm passkeysAvailable callback="/site/5" />);
        await waitFor(() => expect(navigator.locks.request).toHaveBeenCalledTimes(14));
        expect(fetchMock).toHaveBeenCalledTimes(4);
        fireEvent.click(screen.getAllByRole('button', { name: 'Sign in with a passkey' })[4]);
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/5'));
    });

    it.each([false, true])('allows a fresh automatic prompt alongside autofill (stale auto flag %s)', async stale => {
        serverOk();
        mocks.startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
        render(<EmailSignInForm passkeysAvailable autoPrompt={stale} />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(1));
        document.cookie = 'passkey_preferred=true; Path=/';
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/'));
        for (const [, init] of fetchMock.mock.calls.slice(1)) {
            expect(init?.headers).toMatchObject({ 'x-passkey-auto': '1' });
        }
    });

    it('waits for a visible tab before consuming the shortcut', async () => {
        serverOk();
        document.cookie = 'passkey_preferred=true; Path=/';
        const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await Promise.resolve();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(document.cookie).toContain('passkey_preferred=true');
        visibility.mockRestore();
        document.dispatchEvent(new Event('visibilitychange'));
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/'));
    });

    it('starts the full sheet once for a returning browser and honors its callback', async () => {
        serverOk();
        document.cookie = 'passkey_preferred=true; Path=/';
        render(<EmailSignInForm passkeysAvailable autoPrompt callback="/site/42" />);
        await waitFor(() => expect(mocks.replace).toHaveBeenCalledWith('/site/42'));
        expect(mocks.startAuthentication).toHaveBeenCalledExactlyOnceWith({ optionsJSON: OPTIONS, useBrowserAutofill: false });
        expect(document.cookie).not.toContain('passkey_preferred=true');
    });

    it('consumes the shortcut on cancellation and leaves email and manual retry available', async () => {
        serverOk();
        document.cookie = 'passkey_preferred=true; Path=/';
        mocks.supportsAutofill.mockResolvedValue(false);
        mocks.startAuthentication.mockRejectedValueOnce(domError('NotAllowedError'));
        const { unmount } = render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(1));
        expect(document.cookie).not.toContain('passkey_preferred=true');
        expect(screen.queryByRole('alert')).toBeNull();
        expect(screen.getByLabelText('Email')).toBeTruthy();
        unmount();
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(mocks.supportsAutofill).toHaveBeenCalled());
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(2);
    });

    it('does not race email or manual sign-in against a pending automatic request', async () => {
        document.cookie = 'passkey_preferred=true; Path=/';
        let release!: (response: Response) => void;
        fetchMock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
        render(<EmailSignInForm passkeysAvailable autoPrompt />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
        fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));
        expect(fetchMock).toHaveBeenCalledTimes(1);
        release(json({}, 500));
        await screen.findByRole('alert');
        expect(screen.getByLabelText('Email').hasAttribute('disabled')).toBe(false);
        expect(document.cookie).not.toContain('passkey_preferred=true');
    });

    it('no passkey UI renders when passkeys are unavailable', async () => {
        render(<EmailSignInForm />);
        expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
        expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('email');
        await Promise.resolve();
        expect(mocks.startAuthentication).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('the email field carries username webauthn when available', () => {
        serverOk();
        render(<EmailSignInForm passkeysAvailable />);
        expect(screen.getByLabelText('Email').getAttribute('autocomplete')).toBe('username webauthn');
    });

    it('starts autofill once on mount and signs in when the person picks a passkey', async () => {
        serverOk();
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
        expect(mocks.startAuthentication).toHaveBeenCalledWith({ optionsJSON: OPTIONS, useBrowserAutofill: true });
        expect(fetchMock).toHaveBeenCalledWith('/api/auth/passkey/verify', expect.objectContaining({ body: JSON.stringify(ASSERTION) }));
    });

    it('skips autofill where the browser has none but still offers the button', async () => {
        mocks.supportsAutofill.mockResolvedValue(false);
        serverOk();
        render(<EmailSignInForm passkeysAvailable />);
        await screen.findByRole('button', { name: 'Sign in with a passkey' });
        expect(mocks.startAuthentication).not.toHaveBeenCalled();
    });

    it('hides the button where WebAuthn is unsupported', () => {
        mocks.supports.mockReturnValue(false);
        render(<EmailSignInForm passkeysAvailable />);
        expect(screen.queryByRole('button', { name: 'Sign in with a passkey' })).toBeNull();
    });

    it('hands pending autofill options to the button without racing challenge cookies', async () => {
        let release!: (response: Response) => void;
        serverOk();
        fetchMock.mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
        release(json(OPTIONS));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/auth/passkey/options', '/api/auth/passkey/verify']);
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
        expect(mocks.startAuthentication).toHaveBeenCalledWith({ optionsJSON: OPTIONS, useBrowserAutofill: false });
    });

    it('keeps the autofill redirect and prevents another ceremony while verification is pending', async () => {
        let release!: (response: Response) => void;
        fetchMock.mockResolvedValueOnce(json(OPTIONS))
            .mockImplementationOnce(() => new Promise<Response>(resolve => { release = resolve; }));
        render(<EmailSignInForm passkeysAvailable callback="/site/1" />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
        const button = screen.getByRole('button', { name: 'Sign in with a passkey' });
        fireEvent.click(button);
        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(button.getAttribute('aria-disabled')).toBe('true');
        expect(screen.getByLabelText('Email').hasAttribute('readonly')).toBe(true);
        expect(screen.getByLabelText('Email').hasAttribute('disabled')).toBe(false);
        release(json({ next: '/account' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
        expect(mocks.push).toHaveBeenCalledTimes(1);
    });

    it('allows a manual retry when autofill verification fails', async () => {
        serverOk();
        fetchMock.mockResolvedValueOnce(json(OPTIONS)).mockResolvedValueOnce(json({}, 400));
        render(<EmailSignInForm passkeysAvailable />);
        expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(2);
    });

    it('skips late autofill support when a manual sign-in has started', async () => {
        let release!: (supported: boolean) => void;
        mocks.supportsAutofill.mockReturnValue(new Promise<boolean>(resolve => { release = resolve; }));
        serverOk();
        render(<EmailSignInForm passkeysAvailable />);
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
        release(true);
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(mocks.startAuthentication).toHaveBeenCalledTimes(1);
        expect(mocks.startAuthentication).toHaveBeenCalledWith({ optionsJSON: OPTIONS, useBrowserAutofill: false });
    });

    it('ends the waiting autofill ceremony when the button is pressed, then signs in', async () => {
        mocks.startAuthentication.mockImplementationOnce(() => new Promise(() => undefined));
        serverOk();
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(1));
        mocks.cancelCeremony.mockClear();
        mocks.startAuthentication.mockResolvedValueOnce(ASSERTION);
        fireEvent.click(screen.getByRole('button', { name: 'Sign in with a passkey' }));
        expect(mocks.cancelCeremony).toHaveBeenCalled();
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/account'));
        expect(mocks.startAuthentication).toHaveBeenLastCalledWith({ optionsJSON: OPTIONS, useBrowserAutofill: false });
    });

    it('ends the autofill ceremony when the email form is submitted', async () => {
        mocks.startAuthentication.mockImplementation(() => new Promise((_, reject) => {
            mocks.cancelCeremony.mockImplementation(() => reject(domError('AbortError')));
        }));
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/passkey/options' ? json(OPTIONS) : json({ challengeId: 'c1' })));
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalled());
        mocks.cancelCeremony.mockClear();
        fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'owner@example.com' } });
        fireEvent.click(screen.getByRole('button', { name: 'Email me a sign-in code' }));
        expect(mocks.cancelCeremony).toHaveBeenCalled();
        await screen.findByLabelText('Sign-in code');
        fireEvent.click(screen.getByRole('button', { name: 'Use a different email' }));
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalledTimes(2));
    });

    it('prefers the page the person was heading to', async () => {
        serverOk();
        render(<EmailSignInForm passkeysAvailable callback="/site/1" />);
        await waitFor(() => expect(mocks.push).toHaveBeenCalledWith('/site/1'));
    });

    it.each(['NotAllowedError', 'AbortError'])('shows nothing when the person cancels (%s)', async (name) => {
        mocks.supportsAutofill.mockResolvedValue(false);
        serverOk();
        mocks.startAuthentication.mockRejectedValue(domError(name));
        render(<EmailSignInForm passkeysAvailable />);
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('button', { name: 'Sign in with a passkey' }).getAttribute('aria-disabled')).not.toBe('true'));
        expect(screen.queryByRole('alert')).toBeNull();
        expect(mocks.push).not.toHaveBeenCalled();
    });

    it('shows the passkey failure message for other errors', async () => {
        mocks.supportsAutofill.mockResolvedValue(false);
        serverOk();
        mocks.startAuthentication.mockRejectedValue(domError('SecurityError'));
        render(<EmailSignInForm passkeysAvailable />);
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
    });

    it('shows the failure message when the server refuses the passkey', async () => {
        mocks.supportsAutofill.mockResolvedValue(false);
        fetchMock.mockImplementation(async (url) => (url === '/api/auth/passkey/options' ? json(OPTIONS) : json({ error: 'passkey_failed' }, 400)));
        render(<EmailSignInForm passkeysAvailable />);
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe(FAILED);
        expect(mocks.push).not.toHaveBeenCalled();
    });

    it('says when to try again on a 429 from the button, but stays quiet for autofill', async () => {
        fetchMock.mockImplementation(async () => json({ error: 'retry_later', retryAfter: 'not a date' }, 429));
        render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        expect(screen.queryByRole('alert')).toBeNull();
        fireEvent.click(await screen.findByRole('button', { name: 'Sign in with a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe('Too many tries. Try again after a few minutes.');
    });

    it('ends the ceremony when it unmounts', async () => {
        mocks.startAuthentication.mockImplementation(() => new Promise(() => undefined));
        serverOk();
        const { unmount } = render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(mocks.startAuthentication).toHaveBeenCalled());
        mocks.cancelCeremony.mockClear();
        unmount();
        expect(mocks.cancelCeremony).toHaveBeenCalled();
    });

    it('never starts autofill after unmounting during the support check', async () => {
        let release: (value: boolean) => void = () => undefined;
        mocks.supportsAutofill.mockReturnValue(new Promise<boolean>(resolve => { release = resolve; }));
        serverOk();
        const { unmount } = render(<EmailSignInForm passkeysAvailable />);
        unmount();
        release(true);
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(mocks.startAuthentication).not.toHaveBeenCalled();
    });

    it('never starts autofill after unmounting during the options fetch', async () => {
        let release: (value: Response) => void = () => undefined;
        fetchMock.mockImplementation(() => new Promise<Response>(resolve => { release = resolve; }));
        const { unmount } = render(<EmailSignInForm passkeysAvailable />);
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        unmount();
        release(json(OPTIONS));
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(mocks.startAuthentication).not.toHaveBeenCalled();
    });
});
