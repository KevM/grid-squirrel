import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';
import SupportPage from './page';

describe('/support', () => {
    it('uses the page name alone in the heading', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html).toMatch(/<h1[^>]*>Support<\/h1>/);
    });

    it('explains the former name in Tesla and separates sign-in from connecting a home', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html).toContain('email code or a passkey');
        expect(html).toContain('email address you confirmed with Grid Squirrel');
        expect(html).toContain('only ever signed in through Tesla');
        expect(html).toContain('connect a Tesla account');
        expect(html).toContain(TRANSITION_COPY.supportQuestion);
        expect(html).toContain(TRANSITION_COPY.supportAnswer);
    });

    it('explains recovery limits and where to check the reserve during an outage', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html.includes('last successful backup')).toBe(true);
        expect(html.includes('readings still available from Tesla')).toBe(true);
        expect(html.includes('check your backup reserve in the Tesla app')).toBe(true);
    });

    it('directs support requests only to email', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(SUPPORT_EMAIL).toBe('support@gridsquirrel.app');
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
        expect(html).not.toContain('Preview diagnostics');
        expect(html).not.toContain('discord.gg');
        expect(html).not.toMatch(/github\.com\/[^/]+\/[^/]+\/issues/i);
    });
});
