// @vitest-environment happy-dom

import { cleanup, render as renderInBrowser, screen } from '@testing-library/react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReauthReason } from '@/lib/reauth-reason';
import { TRANSITION_COPY } from '@/lib/brand';
import { SignInRequired } from './SignInRequired';

const messages: Record<ReauthReason, { title: string; body: string }> = {
    'signed-out': {
        title: 'Sign in to continue',
        body: 'Sign in with your Tesla account to see your Powerwall.',
    },
    'session-expired': {
        title: 'Your session expired',
        body: 'Your session expired. Sign in to continue.',
    },
    // Placeholder copy; Task 2 replaces these with the gate screens.
    'email-unconfirmed': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
    'tesla-connect': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
    'tesla-reconnect': {
        title: 'Reconnect Tesla',
        body: 'Grid Squirrel lost access to your Tesla account. Sign in with Tesla to reconnect and continue.',
    },
};

const render = (reason: ReauthReason) => renderToStaticMarkup(
    <SignInRequired reason={reason} callbackPath="/site/abc?view=bill" />,
);

describe('SignInRequired', () => {
    afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

    it.each(Object.entries(messages) as [ReauthReason, (typeof messages)[ReauthReason]][])(
        'renders the %s copy and sign-in-required marker',
        (reason, message) => {
            const html = render(reason);
            expect(html).toContain('<h1');
            expect(html).toContain(message.title);
            expect(html).toContain(message.body);
            expect(html).toContain('data-sign-in-required');
        },
    );

    it('encodes the callback path and exposes named sign-in and sign-out controls', () => {
        renderInBrowser(<SignInRequired reason="session-expired" callbackPath="/site/abc?view=bill" />);

        const signIn = screen.getByRole('link', { name: 'Sign in with Tesla' });
        expect(signIn.getAttribute('href')).toBe('/login?callback=%2Fsite%2Fabc%3Fview%3Dbill');
        expect(signIn.getAttribute('tabindex')).toBe('0');

        const signOut = screen.getByRole('button', { name: 'Sign out' });
        expect(signOut.getAttribute('type')).toBe('submit');
        expect(signOut.getAttribute('tabindex')).toBe('0');
        expect(signOut.closest('form')?.getAttribute('action')).toBe('/logout');
        expect(signOut.closest('form')?.getAttribute('method')).toBe('post');
    });

    it('offers no sign-out when there is no session to end', () => {
        renderInBrowser(<SignInRequired reason="signed-out" callbackPath="/profile" />);
        expect(screen.queryByRole('button', { name: 'Sign out' })).toBeNull();
    });

    it.each(['session-expired', 'tesla-reconnect'] as const)('offers sign-out for a stale %s session', reason => {
        renderInBrowser(<SignInRequired reason={reason} callbackPath="/profile" />);
        expect(screen.getByRole('button', { name: 'Sign out' })).toBeTruthy();
    });

    it.each(['signed-out', 'session-expired'] as const)('offers email sign-in for %s when accounts sign-in is on', reason => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        renderInBrowser(<SignInRequired reason={reason} callbackPath="/profile" />);
        expect(screen.getByRole('link', { name: 'Sign in with email' }).getAttribute('href')).toBe('/sign-in?callback=%2Fprofile');
    });

    it('offers only Tesla when accounts sign-in is off', () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        renderInBrowser(<SignInRequired reason="signed-out" callbackPath="/profile" />);
        expect(screen.queryByRole('link', { name: 'Sign in with email' })).toBeNull();
    });

    it('offers only Tesla for a Tesla reconnect even when accounts sign-in is on', () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        renderInBrowser(<SignInRequired reason="tesla-reconnect" callbackPath="/profile" />);
        expect(screen.queryByRole('link', { name: 'Sign in with email' })).toBeNull();
    });

    it('shows the Tesla consent note under the sign-in action', () => {
        expect(render('signed-out')).toContain(TRANSITION_COPY.signInNote);
    });
});
