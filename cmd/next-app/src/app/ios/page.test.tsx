import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL } from '@/lib/brand';
import IosPage from './page';

describe('/ios', () => {
    it('uses the same Grid Squirrel sign-in as the web', async () => {
        const html = renderToStaticMarkup(await IosPage());
        expect(html).toContain('email code or a passkey');
        expect(html).toContain('If you haven’t connected your Powerwall yet');
        expect(html).toContain('Try the demo');
        expect(html).not.toContain('Sign in with your Tesla account');
    });

    it('explains pricing beyond the beta', async () => {
        const html = renderToStaticMarkup(await IosPage());
        expect(html).toContain('Free now and after the beta');
        expect(html).toContain('server costs');
    });

    it('directs feedback to the support email address', async () => {
        const html = renderToStaticMarkup(await IosPage());
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
        expect(html).not.toContain('discord.gg');
    });
});
