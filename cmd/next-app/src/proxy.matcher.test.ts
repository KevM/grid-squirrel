import { describe, expect, it } from 'vitest';
// Kept separate from proxy.test.ts: loading Next's testing utils alongside the
// proxy handler breaks NextResponse cookie handling (AsyncLocalStorage invariant).
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { config } from './proxy';

describe('proxy matcher', () => {
    it('runs on app routes', () => {
        expect(unstable_doesMiddlewareMatch({ config, url: '/dashboard' })).toBe(true);
    });

    it('skips .well-known assets so they never receive a site_auth Set-Cookie', () => {
        expect(unstable_doesMiddlewareMatch({
            config,
            url: '/.well-known/appspecific/com.tesla.3p.public-key.pem',
        })).toBe(false);
    });

    // Static images never need the session refresh, and a refresh there would put a
    // Set-Cookie on a cacheable image response.
    it.each([
        '/brand/icon-light.png',
        '/brand/favicon-dark.png',
        '/brand/solar-home.svg',
        '/icon.png',
        '/apple-touch-icon.png',
        '/apple-touch-icon-precomposed.png',
        '/apple-icon.png',
        '/mcp-icon.png',
        '/trmnl-icon-500.png',
        '/favicon.ico',
        '/about/screenshot.jpg',
    ])('skips the static image %s', (url) => {
        expect(unstable_doesMiddlewareMatch({ config, url })).toBe(false);
    });

    it.each(['/api/site/abc/power', '/brand', '/settings/branding', '/trmnl'])('still runs on %s', (url) => {
        expect(unstable_doesMiddlewareMatch({ config, url })).toBe(true);
    });
});
