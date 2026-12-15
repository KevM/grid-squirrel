import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import AccountDeleteDonePage from './page';

const render = async (reason?: string) =>
    renderToStaticMarkup(await AccountDeleteDonePage({ searchParams: Promise.resolve(reason ? { reason } : {}) }));

describe('/account-delete/done', () => {
    it('tells people Tesla lists the app under its earlier name', async () => {
        const html = await render();
        expect(html).toContain('Your Grid Squirrel account has been deleted.');
        expect(html).toContain(TRANSITION_COPY.teslaAppListing);
    });

    it('says there was nothing to delete when the Tesla login had no account, and keeps the Tesla removal step', async () => {
        const html = await render('no-account');
        expect(html).toContain('There&#x27;s no Grid Squirrel account for this Tesla login, so there&#x27;s nothing to delete.');
        expect(html).not.toContain('has been deleted');
        expect(html).not.toContain('Backups can keep deleted data');
        expect(html).toContain(TRANSITION_COPY.teslaAppListing);
    });
});
