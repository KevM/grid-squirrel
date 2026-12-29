import { describe, expect, it } from 'vitest';
import nextConfig from '../next.config';

describe('next.config security headers', () => {
    it('forbids framing the OAuth consent pages (clickjacking)', async () => {
        const rules = (await nextConfig.headers?.()) ?? [];
        const oauth = rules.find(rule => rule.source === '/oauth/:path*');
        expect(oauth?.headers).toEqual(expect.arrayContaining([
            { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
            { key: 'X-Frame-Options', value: 'DENY' },
        ]));
    });

    it('lets browsers cache /brand assets instead of revalidating every load', async () => {
        const rules = (await nextConfig.headers?.()) ?? [];
        const brand = rules.find(rule => rule.source === '/brand/:path*');
        expect(brand?.headers).toEqual([
            { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ]);
    });

    it('sends nosniff and a strict referrer policy on every path', async () => {
        const rules = (await nextConfig.headers?.()) ?? [];
        const all = rules.find(rule => rule.source === '/:path*');
        expect(all?.headers).toEqual(expect.arrayContaining([
            { key: 'X-Content-Type-Options', value: 'nosniff' },
            { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        ]));
        // First, so a path-specific rule can still override it.
        expect(rules[0]?.source).toBe('/:path*');
    });

    // An SVG opened directly runs in the app origin; sandbox it and allow only inline styles.
    it.each(['/brand/:file(.*\\.svg)', '/_next/static/media/:file(.*\\.svg)'])('sandboxes SVGs served from %s', async (source) => {
        const rules = (await nextConfig.headers?.()) ?? [];
        expect(rules.find(rule => rule.source === source)?.headers).toEqual(expect.arrayContaining([
            { key: 'Content-Security-Policy', value: "default-src 'none'; style-src 'unsafe-inline'; sandbox" },
        ]));
    });

    it('lets browsers cache the root icons for a day too', async () => {
        const rules = (await nextConfig.headers?.()) ?? [];
        const icons = rules.find(rule => rule.source.startsWith('/:icon('));
        expect(icons?.headers).toEqual([
            { key: 'Cache-Control', value: 'public, max-age=86400, stale-while-revalidate=604800' },
        ]);
        const pattern = new RegExp(`^${icons?.source.slice('/:icon('.length, -1)}$`);
        for (const name of ['icon.png', 'mcp-icon.png', 'trmnl-icon.png', 'trmnl-icon-500.png', 'apple-touch-icon.png', 'apple-touch-icon-precomposed.png', 'favicon.ico']) {
            expect(name, name).toMatch(pattern);
        }
        expect('camera-scan-steps.png').not.toMatch(pattern);
    });

    it.each(['/sign-in/:path*', '/account/:path*', '/trmnl/install'])('blocks framing and referrer leaks on %s', async source => {
        const rules = (await nextConfig.headers?.()) ?? [];
        expect(rules.find(rule => rule.source === source)?.headers).toEqual(expect.arrayContaining([
            { key: 'Content-Security-Policy', value: "frame-ancestors 'none'" },
            { key: 'X-Frame-Options', value: 'DENY' },
            { key: 'Referrer-Policy', value: 'no-referrer' },
        ]));
        // After the site-wide rule, so its referrer policy wins here.
        expect(rules.findIndex(rule => rule.source === source)).toBeGreaterThan(rules.findIndex(rule => rule.source === '/:path*'));
    });
});

describe('next.config redirects', () => {
    it('sends /trmnl/add to the plugin on trmnl.com, temporarily so the target can change', async () => {
        const rules = (await nextConfig.redirects?.()) ?? [];
        expect(rules.find(rule => rule.source === '/trmnl/add')).toEqual({
            source: '/trmnl/add',
            destination: 'https://trmnl.com/plugin_settings/new?keyname=grid_squirrel_for_powerwall',
            permanent: false,
        });
    });
});
