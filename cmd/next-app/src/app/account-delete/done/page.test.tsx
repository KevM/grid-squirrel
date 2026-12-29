import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TRANSITION_COPY } from '@/lib/brand';
import AccountDeleteDonePage from './page';

const render = async (reason?: string, app?: string) =>
    renderToStaticMarkup(await AccountDeleteDonePage({ searchParams: Promise.resolve({ reason, app }) }));

describe('/account-delete/done', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('links to revoke the app used by the deleted account', async () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:pwusage');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'grid-id');
        expect(await render(undefined, 'tesla:gridsquirrel')).toContain('revoke_client_id=grid-id');
    });

    it.each([undefined, 'unknown'])('falls back to the consent app for %s', async app => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        vi.stubEnv('DEV_TESLA_GRIDSQUIRREL_CLIENT_ID', 'grid-id');
        expect(await render(undefined, app)).toContain('revoke_client_id=grid-id');
    });

    it('explains offline data, shared homes and connected apps after deletion', async () => {
        const html = await render();
        expect(html).toContain('Offline devices');
        expect(html).toContain('shared homes');
        expect(html).toContain('Connected apps');
        expect(html).not.toContain('next time it opens');
    });

    it('tells people older Tesla connections may use the earlier name', async () => {
        const html = await render();
        expect(html).toContain('This page can’t verify deletion');
        expect(html).toContain('Archive cleanup is separate');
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
