import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({
    useParams: () => ({}),
    usePathname: () => '/',
    useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
    useSearchParams: () => new URLSearchParams(),
}));

import { GlobalHeader } from './GlobalHeader';

describe('GlobalHeader', () => {
    it('pairs the icon with the name and shows About instead of account controls on home', () => {
        const html = renderToStaticMarkup(<GlobalHeader />);
        expect(html).toMatch(/<\/picture>[\s\S]*?<span[^>]*>Grid Squirrel<\/span>/);
        expect(html).toContain('href="/about"');
        expect(html).not.toMatch(/\/profile|\/logout|mobile-menu/);
    });

    // Through the image optimizer: sized WebP/AVIF, immutable caching, no proxy hop.
    it('shows the optimized dark app icon in dark mode and the light one otherwise', () => {
        const html = renderToStaticMarkup(<GlobalHeader />);
        expect(html).toMatch(/<source media="\(prefers-color-scheme: dark\)" srcSet="\/_next\/image\?url=[^"]*icon-dark\.png[^"]*"/);
        expect(html).toMatch(/<img[^>]*src="\/_next\/image\?url=[^"]*icon-light\.png[^"]*"/);
        expect(html).not.toMatch(/src="\/brand\/icon-light\.png"/);
        // Fixed 40 px: density descriptors (1x, 2x), so no sizes attribute is needed on either.
        expect(html).toMatch(/<source[^>]*srcSet="[^"]* 1x, [^"]* 2x"/);
        expect(html).toMatch(/<img[^>]*srcSet="[^"]* 1x, [^"]* 2x"/);
    });
});
