import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { BatterySection } from './battery-section';

describe('BatterySection', () => {
    // <source> does not inherit sizes from <img>; without it a width srcSet assumes 100vw
    // and dark mode downloads a 2-4x larger photo than light mode for the same slot.
    it('gives the dark-mode source the same sizes as the image', () => {
        const html = renderToStaticMarkup(<BatterySection />);
        const source = html.match(/<source[^>]*>/)?.[0] ?? '';
        const img = html.match(/<img[^>]*>/)?.[0] ?? '';
        expect(source).toContain('media="(prefers-color-scheme: dark)"');
        expect(source).toContain('sizes="(max-width: 640px) 100vw, 448px"');
        expect(img).toContain('sizes="(max-width: 640px) 100vw, 448px"');
    });
});
