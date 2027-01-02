import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Real auth-checks, SiteRepo, account operations and AnnouncementRepo run against a fake
// pool, so these tests count the SQL a Home visit issues on a cold cache.
const h = vi.hoisted(() => ({
    known: false,
    preferred: false,
    signedOut: false,
    queries: [] as string[],
    token: null as Record<string, unknown> | null,
    cookie: 'jwt' as string | undefined,
    authState: { is_active: true, session_version: 0, roles: ['user'], created_at_seconds: null } as Record<string, unknown> | null,
    teslaState: { is_active: true, auth_status: 'active', tesla_refresh_state: 'ok', refresh_lock_expires: null, tesla_refresh_retry_after: null, has_refresh_token: true } as Record<string, unknown>,
    siteRows: [] as { id: string; name: string; readOnly?: boolean }[],
    memos: [] as Map<string, unknown>[],
    redirect: vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }),
}));

vi.mock('react', async importOriginal => ({
    ...await importOriginal<typeof import('react')>(),
    // React's request memo, reset per test (vitest has no RSC request scope).
    cache: <A extends unknown[], R>(fn: (...args: A) => R) => {
        const memo = new Map<string, R>();
        h.memos.push(memo as Map<string, unknown>);
        return (...args: A) => {
            const key = JSON.stringify(args);
            if (!memo.has(key)) memo.set(key, fn(...args));
            return memo.get(key)!;
        };
    },
}));

vi.mock('@/lib/db', async importOriginal => {
    const query = vi.fn(async (sql: string, params?: unknown[]) => {
        h.queries.push(sql);
        if (sql.includes('has_refresh_token')) return { rows: [h.teslaState] };
        if (sql.includes('allowed.read_only')) return { rows: h.siteRows };
        if (sql.includes('FROM "User"')) return { rows: h.authState ? [h.authState] : [] };
        if (sql.includes('SELECT id, name FROM "Site"')) {
            const ids = Array.isArray(params?.[0]) ? (params as [string[]])[0] : null;
            return { rows: ids ? h.siteRows.filter(r => ids.includes(r.id)) : h.siteRows };
        }
        if (sql.includes('"SystemAnnouncement"')) return { rows: [{ id: 'a1', title: 'Hello', content: 'Update', created_at: new Date() }] };
        throw new Error(`unexpected query: ${sql}`);
    });
    return { ...await importOriginal<typeof import('@/lib/db')>(), pool: { query }, getDb: () => ({ query }) };
});
vi.mock('next/headers', () => ({
    headers: async () => new Headers({ host: 'app.example.com' }),
    cookies: async () => ({ get(name: string) {
        if (name === 'passkey_known' && h.known) return { value: 'true' };
        if (name === 'passkey_signed_out' && h.signedOut) return { value: 'true' };
        if (name === 'passkey_preferred' && h.preferred) return { value: 'true' };
        return name === 'site_auth' && h.cookie ? { value: h.cookie } : undefined;
    } }),
}));
vi.mock('@/components/auth/PasskeySignIn', async importOriginal => {
    const { WelcomeSignIn } = await importOriginal<typeof import('@/components/auth/PasskeySignIn')>();
    return { WelcomeSignIn: vi.fn(WelcomeSignIn) };
});
vi.mock('next/navigation', () => ({ redirect: h.redirect, useRouter: () => ({}) }));
vi.mock('@/lib/auth-jwt', async importOriginal => ({
    ...await importOriginal<typeof import('@/lib/auth-jwt')>(),
    verifySiteToken: () => h.token,
}));

import { renderToStaticMarkup } from 'react-dom/server';

import { WelcomeSignIn } from '@/components/auth/PasskeySignIn';
import { SignInRequired } from '@/components/auth/SignInRequired';
import { GET as status } from './api/auth/status/route';
import { resolveReauthReason } from '@/lib/reauth';
import Home, { metadata } from './page';

const siteQueries = () => h.queries.filter(q => q.includes('"Site"'));

describe('Home', () => {
    afterEach(() => { vi.unstubAllEnvs(); });

    beforeEach(() => {
        h.signedOut = false;
        h.known = false;
        h.preferred = false;
        h.queries.length = 0;
        h.memos.forEach(m => m.clear());
        h.cookie = 'jwt';
        h.token = { sub: 'user-1', sites: [], roles: ['user'], sv: 0 };
        h.authState = { is_active: true, session_version: 0, roles: ['user'], created_at_seconds: null };
        h.siteRows = [];
        h.teslaState = { is_active: true, auth_status: 'active', tesla_refresh_state: 'ok', refresh_lock_expires: null, tesla_refresh_retry_after: null, has_refresh_token: true };
        h.redirect.mockClear();
    });

    it.each(['home', 'compat'])('allows a verified unmapped reader through Home and status in %s', async mode => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
        vi.stubEnv('HOME_MEMBERSHIP_READS', mode);
        h.teslaState = { ...h.teslaState, email_verified: true, has_refresh_token: false, has_tesla_subject: false };
        h.siteRows = [{ id: 'shared', name: 'Shared', readOnly: true }];
        await expect(Home()).rejects.toThrow('REDIRECT:/site/shared');
        expect((await status(new Request('https://example.com/api/auth/status'))).status).toBe(204);
        expect(await resolveReauthReason()).toBe('tesla-connect'); // OAuth and admin stay strict.
        h.teslaState.has_tesla_subject = true;
        await expect(Home()).rejects.toThrow('REDIRECT:/site/shared');
        h.teslaState.email_verified = false;
        expect(await Home()).toMatchObject({ props: { reason: 'email-unconfirmed' } });
        h.teslaState.email_verified = true;
        h.siteRows = []; // New request after removal.
        h.memos.forEach(m => m.clear());
        expect(await Home()).toMatchObject({ props: { reason: 'tesla-reconnect' } });
        expect((await status(new Request('https://example.com/api/auth/status'))).status).toBe(409);
    });

    it.each([['false', 'home'], ['true', '']])('requires both Home switches (%s, %s)', async (shared, reader) => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', shared);
        vi.stubEnv('HOME_MEMBERSHIP_READS', reader);
        h.teslaState = { ...h.teslaState, email_verified: true, has_refresh_token: false, has_tesla_subject: false };
        h.siteRows = [{ id: 'legacy', name: 'Legacy' }];
        expect(await Home()).toMatchObject({ props: { reason: 'tesla-connect' } });
    });

    it('reads the announcement only for the login screen', async () => {
        h.cookie = undefined;
        expect(await Home()).toBeTruthy();
        expect(h.queries).toHaveLength(1);
        expect(h.queries[0]).toContain('"SystemAnnouncement"');
    });

    it('shows the session-expired screen for a revoked session after one auth query', async () => {
        h.authState = { is_active: true, session_version: 2, roles: ['user'], created_at_seconds: null };
        const tree = await Home();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'session-expired', callbackPath: '/' } });
        expect(h.redirect).not.toHaveBeenCalled();
        expect(h.queries).toHaveLength(1);
        expect(h.queries[0]).toContain('FROM "User"');
    });

    it('shows the tesla-reconnect screen instead of redirecting when Tesla needs reconnecting', async () => {
        h.teslaState = { ...h.teslaState, tesla_refresh_state: 'reconnect_required' };
        const tree = await Home();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'tesla-reconnect', callbackPath: '/' } });
        expect(h.redirect).not.toHaveBeenCalled();
    });

    it.each([
        ['zero sites (car-only)', [], '/products'],
        ['one site', [{ id: 's1', name: 'Home' }], '/site/s1'],
        ['several sites', [{ id: 's1', name: 'Home' }, { id: 's2', name: 'Cabin' }], '/products'],
    ])('redirects %s with one auth and one narrow site query', async (_label, rows, destination) => {
        h.siteRows = rows;
        await expect(Home()).rejects.toThrow(`REDIRECT:${destination}`);
        expect(h.queries).toHaveLength(3);
        expect(siteQueries()).toHaveLength(1);
        expect(siteQueries()[0]).toMatch(/SELECT id, name FROM "Site"/);
        expect(h.queries.some(q => q.includes('Tariff') || q.includes('SystemAnnouncement'))).toBe(false);
    });

    it('asks a legacy token with no subject to sign in again', async () => {
        h.token = { sites: ['gone', 's1'], roles: ['user'] };
        h.siteRows = [{ id: 's1', name: 'Home' }];
        const tree = await Home();
        expect(tree).toMatchObject({ type: SignInRequired, props: { reason: 'session-expired', callbackPath: '/' } });
        expect(h.redirect).not.toHaveBeenCalled();
    });

    it('keeps sign-in focused on Tesla and leaves the marketing examples on About', async () => {
        h.cookie = undefined;
        const html = renderToStaticMarkup(await Home());
        expect(html).toMatch(/href="\/login" aria-describedby="tesla-consent-note"[^>]*><span[^>]*>Sign in with Tesla/);
        expect(html).toContain('id="tesla-consent-note"');
        expect(html).toContain('Latest update · Hello');
        expect(html).not.toMatch(/<details[^>]* open/);
        for (const path of ['/privacy', '/ios', '/support']) expect(html).toContain(`href="${path}"`);
        // Imported, so it is served from a content-hashed URL; the sign-in LCP image loads first.
        expect(html).toMatch(/<img[^>]*fetchPriority="high"/);
        expect(html).not.toContain('/brand/solar-home.svg');
        expect(html).not.toMatch(/solar-acorn|horizon-artwork|voltage-skyline|Now or later|Save your battery|Use power when/);
    });

    it.each([undefined, 'expired'])('takes a returning browser straight to sign-in with cookie %s', async cookie => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        h.cookie = cookie;
        h.token = null;
        h.preferred = true;
        await expect(Home()).rejects.toThrow('REDIRECT:/sign-in?callback=%2F');
    });

    it('keeps the passkey first without redirecting once the automatic prompt was cancelled', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        h.cookie = undefined;
        h.known = true;
        expect(renderToStaticMarkup(await Home())).toContain('Welcome');
        expect(vi.mocked(WelcomeSignIn).mock.calls.at(-1)?.[0].preferred).toBe(true);
    });

    it('keeps the logout landing quiet even when registration finishes in another tab', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
        h.cookie = undefined;
        h.signedOut = true;
        h.preferred = true;
        const landing = renderToStaticMarkup(await Home());
        expect(landing).toContain('Welcome');
        expect(landing).toContain('/sign-in?method=email&amp;callback=%2F');
        h.signedOut = false;
        await expect(Home()).rejects.toThrow('REDIRECT:/sign-in?callback=%2F');
    });

    it('offers only email sign-in on the signed-out screen when accounts sign-in is on', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        h.cookie = undefined;
        const html = renderToStaticMarkup(await Home());
        expect(html).toMatch(/href="\/sign-in"[^>]*><span[^>]*>Sign in with email/);
        // Tesla is a connection, not a sign-in, and /login would bounce a signed-out visitor to /sign-in.
        expect(html).not.toContain('href="/login"');
        expect(html).not.toContain('Sign in with Tesla');
        expect(html).not.toContain('tesla-consent-note');
    });

    it('offers only Tesla on the signed-out screen when accounts sign-in is off', async () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'off');
        h.cookie = undefined;
        const html = renderToStaticMarkup(await Home());
        expect(html).not.toContain('/sign-in');
        expect(html).not.toContain('Sign in with email');
    });

    it('unfurls as a large card with the hero', () => {
        expect(metadata.twitter).toMatchObject({ card: 'summary_large_image' });
        expect(metadata.openGraph).toMatchObject({ images: [{ url: '/og/home', width: 1200, height: 630 }] });
    });
});
