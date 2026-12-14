import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import AccountDeleteDonePage from './page';

describe('/account-delete/done', () => {
    it('tells people Tesla lists the app under its earlier name', () => {
        const html = renderToStaticMarkup(<AccountDeleteDonePage />);
        expect(html).toContain(TRANSITION_COPY.teslaAppListing);
    });
});
