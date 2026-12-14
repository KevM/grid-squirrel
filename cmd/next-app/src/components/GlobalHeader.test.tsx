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

    it('shows the dark app icon in dark mode and the light one otherwise', () => {
        const html = renderToStaticMarkup(<GlobalHeader />);
        expect(html).toMatch(/<source media="\(prefers-color-scheme: dark\)" srcSet="\/brand\/icon-dark\.png"/);
        expect(html).toContain('src="/brand/icon-light.png"');
    });
});
