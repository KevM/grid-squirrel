import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';
import SupportPage from './page';

describe('/support', () => {
    it('uses the page name alone in the heading', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html).toMatch(/<h1[^>]*>Support<\/h1>/);
    });

    it('answers why the address says pwusage', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(html).toContain(TRANSITION_COPY.supportQuestion);
        expect(html).toContain(TRANSITION_COPY.supportAnswer);
    });

    it('gives the Grid Squirrel support address', () => {
        const html = renderToStaticMarkup(<SupportPage />);
        expect(SUPPORT_EMAIL).toBe('support@gridsquirrel.app');
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
    });
});
