import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SUPPORT_EMAIL } from '@/lib/brand';
import IosPage from './page';

describe('/ios', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it.each(['off', undefined])('shows Tesla sign-in when ACCOUNTS_SIGN_IN is %s', async (flag) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', flag);
        const html = renderToStaticMarkup(await IosPage());
        expect(html).toContain('Sign in with Tesla');
        expect(html).not.toMatch(/email code|passkey|haven’t connected your Powerwall|connect a Tesla account/i);
    });

    it('uses the same Grid Squirrel sign-in as the web', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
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
