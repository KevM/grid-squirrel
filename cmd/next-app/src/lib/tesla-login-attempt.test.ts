import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMobileAttemptState, loginAttemptCookieName, newLoginAttemptState, productionLoginRedirect, readLoginAttempt, teslaLoginBaseUrl } from './tesla-login-attempt';
afterEach(() => vi.useRealTimers());
describe('login attempt state', () => {
    it('marks mobile attempts so a callback without the cookie can still return to the app', () => {
        const mobile = newLoginAttemptState(true);
        const web = newLoginAttemptState(false);
        expect(mobile).toMatch(/^v2\.m\.[a-f0-9]{32}$/);
        expect(web).toMatch(/^v2\.[a-f0-9]{32}$/);
        expect(isMobileAttemptState(mobile)).toBe(true);
        expect(isMobileAttemptState(web)).toBe(false);
        expect(loginAttemptCookieName(mobile)).toBe(`auth_attempt_${mobile.slice(5)}`);
        expect(loginAttemptCookieName(web)).toBe(`auth_attempt_${web.slice(3)}`);
    });
    it('only recognises the exact mobile marker', () => {
        for (const state of ['v2.m.', 'v2.m.' + 'a'.repeat(31), 'v2.mm.' + 'a'.repeat(32), 'm.' + 'a'.repeat(32), 'xyz']) {
            expect(isMobileAttemptState(state)).toBe(false);
        }
    });
});
describe('login attempt validation', () => {
    it('does not derive cookie names from arbitrary callback input', () => {
        for (const state of ['xyz', 'v2.', 'v2.' + 'a'.repeat(33), 'v2.auth_state', '../auth_state']) {
            expect(loginAttemptCookieName(state)).toBeUndefined();
        }
    });
    it('rejects expired, malformed and excessively long-lived attempts', () => {
        vi.useFakeTimers();
        const valid = { nonce: 'a'.repeat(32), loginId: '9b47b05a-3f0b-498e-b604-9e43fa7df015', expiresAt: Date.now() + 600_000 };
        expect(readLoginAttempt(JSON.stringify(valid))).toEqual(valid);
        for (const value of ['bad', 'null', JSON.stringify({ ...valid, nonce: 123 }),
            JSON.stringify({ ...valid, mobileState: {} }), JSON.stringify({ ...valid, expiresAt: Date.now() + 601_000 })]) {
            expect(readLoginAttempt(value)).toBeUndefined();
        }
        vi.advanceTimersByTime(600_001);
        expect(readLoginAttempt(JSON.stringify(valid))).toBeUndefined();
    });
    it('keeps a known teslaApp and an absent one (attempts from before multi-app support)', () => {
        vi.useFakeTimers();
        const valid = { nonce: 'a'.repeat(32), loginId: '9b47b05a-3f0b-498e-b604-9e43fa7df015', expiresAt: Date.now() + 600_000 };
        expect(readLoginAttempt(JSON.stringify({ ...valid, teslaApp: 'tesla:gridsquirrel' }))?.teslaApp).toBe('tesla:gridsquirrel');
        const legacy = readLoginAttempt(JSON.stringify(valid));
        expect(legacy).toMatchObject({ nonce: valid.nonce, loginId: valid.loginId });
        expect(legacy?.teslaApp).toBeUndefined();
    });
    // Every other bad field rejects the cookie; an unknown app must not silently become the legacy app.
    it.each(['x', 'tesla:other', '', 7, null])('rejects an attempt whose teslaApp is %j', (teslaApp) => {
        vi.useFakeTimers();
        const valid = { nonce: 'a'.repeat(32), loginId: '9b47b05a-3f0b-498e-b604-9e43fa7df015', expiresAt: Date.now() + 600_000 };
        expect(readLoginAttempt(JSON.stringify({ ...valid, teslaApp }))).toBeUndefined();
    });
    it('keeps a string connectUserId and rejects any other type', () => {
        vi.useFakeTimers();
        const valid = { nonce: 'a'.repeat(32), loginId: '9b47b05a-3f0b-498e-b604-9e43fa7df015', expiresAt: Date.now() + 600_000 };
        expect(readLoginAttempt(JSON.stringify({ ...valid, connectUserId: 'user-1' }))?.connectUserId).toBe('user-1');
        expect(readLoginAttempt(JSON.stringify({ ...valid, connectUserId: 7 }))).toBeUndefined();
    });
});

describe('Tesla login origin by consent app', () => {
    afterEach(() => vi.unstubAllEnvs());

    it('uses the production origin for the default app when production and no consent app is set', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', '');
        expect(teslaLoginBaseUrl('https://anything.example.com')).toBe('https://pwusage.fm.rodeo');
    });

    it('uses the Grid Squirrel origin when the consent app is gridsquirrel in production', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        expect(teslaLoginBaseUrl('https://anything.example.com')).toBe('https://gridsquirrel.app');
    });

    it('returns the configured URL outside production', () => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        expect(teslaLoginBaseUrl('https://anything.example.com')).toBe('https://anything.example.com');
    });

    it('redirects a production login on another origin to the Grid Squirrel login page', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');
        const url = productionLoginRedirect(new NextRequest('https://pwusage.fm.rodeo/login?x=1'));
        expect(url?.toString()).toBe('https://gridsquirrel.app/login?x=1');
    });

    it('does not redirect or throw for an unknown consent app, so the route reports the misconfiguration', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:nope');
        expect(productionLoginRedirect(new NextRequest('https://pwusage.fm.rodeo/login'))).toBeUndefined();
    });

    it('does not redirect for the default app on its own origin', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('TESLA_CONSENT_APP', '');
        expect(productionLoginRedirect(new NextRequest('https://pwusage.fm.rodeo/login?x=1'))).toBeUndefined();
    });
});
