// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ startRegistration: vi.fn() }));
vi.mock('@simplewebauthn/browser', () => ({ startRegistration: mocks.startRegistration, startAuthentication: vi.fn() }));

import { PasskeyList, type PasskeyRow } from './PasskeyList';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const fetchMock = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>();

const FIRST: PasskeyRow = { id: 'p1', createdAt: '2026-11-02T12:00:00.000Z', lastUsedAt: '2026-12-01T12:00:00.000Z' };
const SECOND: PasskeyRow = { id: 'p2', createdAt: '2026-12-03T12:00:00.000Z', lastUsedAt: null };
const date = (iso: string) => new Date(iso).toLocaleDateString(undefined, { dateStyle: 'medium' });

beforeEach(() => {
    fetchMock.mockReset();
    mocks.startRegistration.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) { this.removeAttribute('open'); };
});

afterEach(() => {
    document.cookie = 'passkey_preferred=; Max-Age=0; Path=/';
    cleanup();
    vi.unstubAllGlobals();
});

describe('PasskeyList', () => {
    it('shows each added date, the last-used date, and Never used', () => {
        render(<PasskeyList initialPasskeys={[FIRST, SECOND]} />);
        expect(screen.getByText(date(FIRST.createdAt))).toBeTruthy();
        expect(screen.getByText(date(FIRST.lastUsedAt as string))).toBeTruthy();
        expect(screen.getByText('Never used')).toBeTruthy();
        expect(screen.getAllByRole('button', { name: /^Remove passkey \d/ })).toHaveLength(2);
        expect(screen.getByRole('button', { name: 'Add a passkey' })).toBeTruthy();
    });

    it('removing a passkey asks for confirmation and refreshes the list', async () => {
        fetchMock.mockImplementation(async (url, init) => {
            if (init?.method === 'DELETE') return new Response(null, { status: 204 });
            return json({ passkeys: [SECOND] });
        });
        render(<PasskeyList initialPasskeys={[FIRST, SECOND]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Remove passkey 1' }));
        const dialog = screen.getByRole('dialog', { hidden: true });
        expect(within(dialog).getByRole('heading', { name: 'Remove this passkey?', hidden: true })).toBeTruthy();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(dialog.textContent).not.toContain('only passkey');

        fireEvent.click(within(dialog).getByRole('button', { name: 'Remove passkey', hidden: true }));
        await waitFor(() => expect(screen.queryByRole('dialog', { hidden: true })).toBeNull());
        expect(fetchMock).toHaveBeenCalledWith('/api/account/passkeys/p1', { method: 'DELETE' });
        await waitFor(() => expect(screen.getAllByRole('button', { name: /^Remove passkey \d/ })).toHaveLength(1));
        expect(screen.queryByText(date(FIRST.createdAt))).toBeNull();
    });

    it('cancelling leaves the passkey alone', () => {
        render(<PasskeyList initialPasskeys={[FIRST]} />);
        fireEvent.click(screen.getByRole('button', { name: /^Remove passkey \d/ }));
        fireEvent.click(screen.getByRole('button', { name: 'Cancel', hidden: true }));
        expect(screen.queryByRole('dialog', { hidden: true })).toBeNull();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('says sign-in falls back to email when the last passkey goes', () => {
        render(<PasskeyList initialPasskeys={[FIRST]} />);
        fireEvent.click(screen.getByRole('button', { name: /^Remove passkey \d/ }));
        expect(screen.getByRole('dialog', { hidden: true }).textContent).toContain("you'll sign in with an emailed code");
    });

    it('adds a passkey and refreshes the list', async () => {
        mocks.startRegistration.mockResolvedValue({ id: 'new' });
        fetchMock.mockImplementation(async (url) => {
            if (url === '/api/account/passkeys/registration-options') return json({ challenge: 'c' });
            if (url === '/api/account/passkeys/registration') return json({ id: 'p2', createdAt: SECOND.createdAt });
            return json({ passkeys: [FIRST, SECOND] });
        });
        render(<PasskeyList initialPasskeys={[FIRST]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        await waitFor(() => expect(screen.getAllByRole('button', { name: /^Remove passkey \d/ })).toHaveLength(2));
        expect(document.cookie).toContain('passkey_preferred=true');
        expect(mocks.startRegistration).toHaveBeenCalledWith({ optionsJSON: { challenge: 'c' } });
    });

    it.each(['registration-options', 'registration'])('explains the passkey cap at %s', async stage => {
        mocks.startRegistration.mockResolvedValue({ id: 'new' });
        fetchMock.mockImplementation(async url => url.endsWith(stage)
            ? json({ error: 'passkey_limit' }, 409)
            : json({ challenge: 'c' }));
        render(<PasskeyList initialPasskeys={[FIRST]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe('You have 20 passkeys. Remove one to add another.');
    });

    it.each(['registration-options', 'registration'])('shows the retry time when %s is rate limited', async stage => {
        const retryAfter = '2026-12-15T03:00:00.000Z';
        const time = new Date(retryAfter).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
        mocks.startRegistration.mockResolvedValue({ id: 'new' });
        fetchMock.mockImplementation(async url => url.endsWith(stage)
            ? json({ error: 'retry_later', retryAfter }, 429)
            : json({ challenge: 'c' }));
        render(<PasskeyList initialPasskeys={[FIRST]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe(`Too many tries. Try again after ${time}.`);
    });

    it('asks for a confirmed email first when the server says there is none', async () => {
        fetchMock.mockImplementation(async () => json({ error: 'no_confirmed_email' }, 400));
        render(<PasskeyList initialPasskeys={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        expect((await screen.findByRole('alert')).textContent).toBe('Confirm your email first, then add a passkey.');
    });

    it('shows nothing when the person cancels the OS sheet', async () => {
        const error = new Error('cancelled');
        error.name = 'NotAllowedError';
        mocks.startRegistration.mockRejectedValue(error);
        fetchMock.mockImplementation(async () => json({ challenge: 'c' }));
        render(<PasskeyList initialPasskeys={[]} />);
        fireEvent.click(screen.getByRole('button', { name: 'Add a passkey' }));
        await waitFor(() => expect(mocks.startRegistration).toHaveBeenCalled());
        await waitFor(() => expect(screen.getByRole('button', { name: 'Add a passkey' }).getAttribute('aria-disabled')).not.toBe('true'));
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('keeps every control in the tab order', () => {
        render(<PasskeyList initialPasskeys={[FIRST, SECOND]} />);
        for (const button of screen.getAllByRole('button')) expect(button.getAttribute('tabindex')).toBe('0');
    });

    it('labels Remove buttons by position, not by a locale-formatted date', () => {
        render(<PasskeyList initialPasskeys={[FIRST, SECOND]} />);
        expect(screen.getAllByRole('button', { name: /^Remove passkey \d$/ }).map(b => b.getAttribute('aria-label')))
            .toEqual(['Remove passkey 1', 'Remove passkey 2']);
    });

    it('renders the same markup on the server, whatever the locale', async () => {
        const { renderToStaticMarkup } = await import('react-dom/server');
        const spy = vi.spyOn(Date.prototype, 'toLocaleDateString').mockReturnValue('LOCALE-DATE');
        const markup = renderToStaticMarkup(<PasskeyList initialPasskeys={[FIRST]} />);
        spy.mockRestore();
        expect(markup).not.toContain('LOCALE-DATE');
    });
});
