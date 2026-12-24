import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { SUPPORT_EMAIL } from '@/lib/brand';
import IosPage from './page';

describe('/ios', () => {
    it('directs feedback to the support email address', async () => {
        const html = renderToStaticMarkup(await IosPage());
        expect(html).toContain(`mailto:${SUPPORT_EMAIL}`);
        expect(html).not.toContain('@fm.rodeo');
        expect(html).not.toContain('discord.gg');
    });
});
