import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL, TRANSITION_COPY } from '@/lib/brand';
import PrivacyPage from './page';

describe('/privacy', () => {
    it('tells people Tesla lists the app under its earlier name', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain(TRANSITION_COPY.teslaAppListing);
    });

    it('names Resend and the unsubscribe terms', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(html).toContain('Resend');
        expect(html).toContain('unsubscribe');
    });

    it('gives the Grid Squirrel support address', () => {
        const html = renderToStaticMarkup(<PrivacyPage />);
        expect(SUPPORT_EMAIL).toBe('support@gridsquirrel.app');
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
    });
});
