import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { homeHeroImage } from './og-hero-images';

const root = path.resolve(import.meta.dirname, '../..');

describe('homeHeroImage', () => {
    // The 2400 px source is read only at build time; public/ would serve it from the CDN.
    it('reads the hero source from src/assets/og, not public/', () => {
        expect(existsSync(path.join(root, 'public/brand/horizon-hero.png'))).toBe(false);
        expect(existsSync(path.join(root, 'src/assets/og/horizon-hero.png'))).toBe(true);
        expect(homeHeroImage()).toBeInstanceOf(Response);
    });
});
