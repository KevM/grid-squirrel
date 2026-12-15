import { NextRequest } from 'next/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    canonicalAppOrigin,
    CARRY_OVER_FINISH_PATH,
    CARRY_OVER_ISSUE_PATH,
    CARRY_OVER_START_PATH,
    domainMoveActive,
    isLegacyHostRequest,
    isPageNavigation,
    legacyAppOrigin,
    legacyHostDecision,
} from './domain-move';

afterEach(() => vi.unstubAllEnvs());

function env(values: { app?: string; legacy?: string; nodeEnv?: string }) {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', values.app ?? '');
    vi.stubEnv('LEGACY_APP_URL', values.legacy ?? '');
    if (values.nodeEnv) vi.stubEnv('NODE_ENV', values.nodeEnv);
}

describe('legacyAppOrigin', () => {
    it('returns the origin of LEGACY_APP_URL when it differs from the canonical origin', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo/' });
        expect(legacyAppOrigin()).toBe('https://pwusagebeta.fm.rodeo');
        expect(domainMoveActive()).toBe(true);
    });

    it('is null when LEGACY_APP_URL is unset', () => {
        env({ app: 'https://beta.gridsquirrel.app' });
        expect(legacyAppOrigin()).toBeNull();
        expect(domainMoveActive()).toBe(false);
    });

    it('is null when LEGACY_APP_URL carries credentials', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://u:p@old.example.com' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null for http in production', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'http://old.example.com', nodeEnv: 'production' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null when LEGACY_APP_URL is not a URL', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'not a url' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null when NEXT_PUBLIC_APP_URL is unset', () => {
        env({ legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(legacyAppOrigin()).toBeNull();
        expect(canonicalAppOrigin()).toBeNull();
    });

    it('is null when LEGACY_APP_URL equals NEXT_PUBLIC_APP_URL, so there is no redirect loop', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://beta.gridsquirrel.app/other' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null when only the scheme differs, because requests are matched by host', () => {
        env({ app: 'http://localhost:3000', legacy: 'https://localhost:3000', nodeEnv: 'test' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('accepts http on localhost outside production', () => {
        env({ app: 'http://localhost:3000', legacy: 'http://localhost:3001', nodeEnv: 'test' });
        expect(legacyAppOrigin()).toBe('http://localhost:3001');
    });
});

describe('isLegacyHostRequest', () => {
    it('is true for the legacy host while the move is active', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(isLegacyHostRequest(new NextRequest('https://pwusagebeta.fm.rodeo/x'))).toBe(true);
    });

    it('is false for the new host', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(isLegacyHostRequest(new NextRequest('https://beta.gridsquirrel.app/x'))).toBe(false);
    });

    it('is false for every host when the move is off', () => {
        env({ app: 'https://beta.gridsquirrel.app' });
        expect(isLegacyHostRequest(new NextRequest('https://pwusagebeta.fm.rodeo/x'))).toBe(false);
        expect(isLegacyHostRequest(new NextRequest('https://beta.gridsquirrel.app/x'))).toBe(false);
    });
});

describe('legacyHostDecision', () => {
    const NEW = 'https://beta.gridsquirrel.app';
    const OLD = 'https://pwusagebeta.fm.rodeo';
    const oldHost = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) =>
        new NextRequest(`${OLD}${path}`, init);
    const navigate = { 'sec-fetch-mode': 'navigate' };
    const withCookie = { ...navigate, cookie: 'site_auth=t' };

    beforeEach(() => env({ app: NEW, legacy: OLD }));

    it('serves API, well-known, tesla-callback and carry-over issue paths even for a navigation with a cookie', () => {
        for (const path of [
            '/api/trmnl/markup',
            '/.well-known/oauth-protected-resource',
            '/auth/tesla-callback?code=x',
            `${CARRY_OVER_ISSUE_PATH}?nonce=n&next=%2F`,
        ]) {
            expect(legacyHostDecision(oldHost(path, { headers: withCookie }))).toEqual({ kind: 'serve' });
        }
    });

    it('redirects /login to the same path and query on the canonical origin', () => {
        expect(legacyHostDecision(oldHost('/login?mobile_challenge=abc'))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}/login?mobile_challenge=abc`),
        });
    });

    it('sends a page visit with a site_auth cookie through carry-over start with the path as next', () => {
        expect(legacyHostDecision(oldHost('/history?y=2026', { headers: withCookie }))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}${CARRY_OVER_START_PATH}?next=%2Fhistory%3Fy%3D2026`),
        });
    });

    it('sends a page visit without a cookie straight to the same path on the canonical origin', () => {
        expect(legacyHostDecision(oldHost('/history?y=2026', { headers: navigate }))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}/history?y=2026`),
        });
    });

    it.each(['//evil.example/phish', '/\\evil.example/phish'])(
        'keeps a signed-out visit to %s on the canonical host (no open redirect)',
        (path) => {
            const decision = legacyHostDecision(oldHost(path, { headers: navigate }));
            expect(decision.kind).toBe('redirect');
            if (decision.kind !== 'redirect') return;
            expect(decision.location.origin).toBe(NEW);
            expect(decision.location.pathname).toBe('//evil.example/phish');
        },
    );

    it('serves /login on the old host when production Tesla consent still runs there, so it cannot loop', () => {
        env({ app: 'https://gridsquirrel.app', legacy: 'https://pwusage.fm.rodeo' });
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:pwusage');
        const request = new NextRequest('https://pwusage.fm.rodeo/login?callback=%2F');
        expect(legacyHostDecision(request)).toEqual({ kind: 'serve' });
    });

    it('redirects /login from the old host once production Tesla consent runs on the new host', () => {
        env({ app: 'https://gridsquirrel.app', legacy: 'https://pwusage.fm.rodeo' });
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        const request = new NextRequest('https://pwusage.fm.rodeo/login?callback=%2F');
        expect(legacyHostDecision(request)).toEqual({
            kind: 'redirect',
            location: new URL('https://gridsquirrel.app/login?callback=%2F'),
        });
    });

    it('uses next=/ when the path and query are longer than 3072 characters', () => {
        const longPath = `/history?q=${'a'.repeat(3100)}`;
        expect(legacyHostDecision(oldHost(longPath, { headers: withCookie }))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}${CARRY_OVER_START_PATH}?next=/`),
        });
    });

    it('uses next=/ when the path is unsafe', () => {
        expect(legacyHostDecision(oldHost('//evil.example/x', { headers: withCookie }))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}${CARRY_OVER_START_PATH}?next=/`),
        });
    });

    it('treats a carry-over finish visit on the old host like any other page', () => {
        expect(legacyHostDecision(oldHost(`${CARRY_OVER_FINISH_PATH}?code=c`, { headers: withCookie }))).toEqual({
            kind: 'redirect',
            location: new URL(`${NEW}${CARRY_OVER_START_PATH}?next=${encodeURIComponent(CARRY_OVER_FINISH_PATH + '?code=c')}`),
        });
    });

    it.each([
        ['a POST to /account', oldHost('/account', { method: 'POST', headers: withCookie })],
        ['a GET with rsc: 1', oldHost('/history', { headers: { ...withCookie, rsc: '1' } })],
        ['a GET with next-router-prefetch: 1', oldHost('/history', { headers: { ...withCookie, 'next-router-prefetch': '1' } })],
        ['a GET with sec-fetch-mode: cors', oldHost('/history', { headers: { 'sec-fetch-mode': 'cors', cookie: 'site_auth=t' } })],
    ])('serves %s', (_label, request) => {
        expect(legacyHostDecision(request)).toEqual({ kind: 'serve' });
    });

    it('serves every case when the move is off', () => {
        env({ app: NEW });
        for (const path of ['/login?mobile_challenge=abc', '/history?y=2026', '/api/trmnl/markup']) {
            expect(legacyHostDecision(oldHost(path, { headers: withCookie }))).toEqual({ kind: 'serve' });
        }
    });
});

describe('isPageNavigation', () => {
    const req = (init: { method?: string; headers?: Record<string, string> }) =>
        new NextRequest('https://pwusagebeta.fm.rodeo/history', init);

    it('treats a HEAD with sec-fetch-mode navigate as a navigation', () => {
        expect(isPageNavigation(req({ method: 'HEAD', headers: { 'sec-fetch-mode': 'navigate' } }))).toBe(true);
    });

    it('falls back to accept: text/html when sec-fetch-mode is absent', () => {
        expect(isPageNavigation(req({ headers: { accept: 'text/html,application/xhtml+xml' } }))).toBe(true);
    });

    it('is not a navigation for accept: application/json without sec-fetch-mode', () => {
        expect(isPageNavigation(req({ headers: { accept: 'application/json' } }))).toBe(false);
    });
});
