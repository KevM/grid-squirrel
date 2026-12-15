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
});
