import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    claimCarryover: vi.fn(),
    issueWebSession: vi.fn(async () => true),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/accounts/session-carryover-repo', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/accounts/session-carryover-repo')>();
    return { ...actual, claimCarryover: mocks.claimCarryover };
});
vi.mock('@/lib/web-session', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/web-session')>();
    return { ...actual, issueWebSession: mocks.issueWebSession };
});
vi.mock('@/lib/observability', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/observability')>();
    return { ...actual, logEvent: mocks.logEvent };
});

import { hashCarryoverSecret } from '@/lib/accounts/session-carryover-repo';
import { GET } from './route';

const NEW_HOST = 'https://beta.gridsquirrel.app';
const OLD_HOST = 'https://pwusagebeta.fm.rodeo';
const RAW_NONCE = 'raw-nonce-value';
const COOKIE_NAME = `carryover_nonce_${hashCarryoverSecret(RAW_NONCE).slice(0, 8)}`;

function claimed(overrides: Record<string, unknown> = {}) {
    return {
        ok: true, userId: 'user-1', sessionVersion: 7, nonceHash: hashCarryoverSecret(RAW_NONCE), nextPath: '/x',
        sessionId: 'old-sid', originalIat: 1234, ...overrides,
    };
}

function get(cookie: string | null = RAW_NONCE, base = NEW_HOST, cookieName = COOKIE_NAME): Promise<Response> {
    const headers: Record<string, string> = cookie === null ? {} : { cookie: `${cookieName}=${cookie}` };
    return GET(new NextRequest(`${base}/carry-over/finish?code=the-code`, { headers })) as Promise<Response>;
}

function loggedText(): string {
    return JSON.stringify(mocks.logEvent.mock.calls);
}

describe('GET /carry-over/finish', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.issueWebSession.mockResolvedValue(true);
        vi.stubEnv('NEXT_PUBLIC_APP_URL', NEW_HOST);
        vi.stubEnv('LEGACY_APP_URL', OLD_HOST);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('does nothing when the move is off', async () => {
        vi.stubEnv('LEGACY_APP_URL', '');
        const response = await get();
        expect(response.status).toBe(307);
        expect(mocks.claimCarryover).not.toHaveBeenCalled();
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
    });

    it('starts a session when the cookie matches the code', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        const response = await get();
        expect(mocks.claimCarryover).toHaveBeenCalledWith('the-code');
        expect(mocks.issueWebSession).toHaveBeenCalledWith(
            'user-1', expect.anything(), 'carry-over', undefined,
            { continuingSessionVersion: 7, sessionId: 'old-sid', originalIat: 1234 },
        );
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toContain(`${COOKIE_NAME}=;`);
        expect(response.headers.get('set-cookie')).toMatch(/Max-Age=0/i);
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'accounts.carryover.redeemed', expect.any(Object));
    });

    it('falls back to a fresh session when the old token carried no sid or original issue time', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed({ sessionId: null, originalIat: null }));
        await get();
        expect(mocks.issueWebSession).toHaveBeenCalledWith(
            'user-1', expect.anything(), 'carry-over', undefined, { continuingSessionVersion: 7 },
        );
    });

    it.each([
        ['missing', null],
        ['different', 'some-other-nonce'],
    ])('refuses a %s nonce cookie', async (_label, cookie) => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        const response = await get(cookie);
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'nonce_mismatch' });
    });

    it.each(['used', 'expired', 'unknown'])('redirects home without a session when the code is %s', async (reason) => {
        mocks.claimCarryover.mockResolvedValue({ ok: false, reason });
        const response = await get();
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/`);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason });
    });

    it('does not accept another flow\'s nonce cookie', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        await get(RAW_NONCE, NEW_HOST, 'carryover_nonce_ffffffff');
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'nonce_mismatch' });
    });

    it.each([
        ['a HEAD request', {}, 'HEAD'],
        ['a subresource (sec-fetch-mode: no-cors)', { 'sec-fetch-mode': 'no-cors' }, 'GET'],
        ['a prefetch', { 'sec-purpose': 'prefetch' }, 'GET'],
    ])('claims nothing for %s', async (_label, headers, method) => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        const response = await GET(new NextRequest(`${NEW_HOST}/carry-over/finish?code=the-code`, {
            method, headers: { ...headers, cookie: `${COOKIE_NAME}=${RAW_NONCE}` },
        })) as Response;
        expect(response.status).toBe(307);
        expect(mocks.claimCarryover).not.toHaveBeenCalled();
        expect(mocks.issueWebSession).not.toHaveBeenCalled();
    });

    it('logs unknown for a request without a code', async () => {
        const response = await GET(new NextRequest(`${NEW_HOST}/carry-over/finish`));
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/`);
        expect(mocks.claimCarryover).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'unknown' });
    });

    it('redirects home, signed out, when claiming the code throws', async () => {
        mocks.claimCarryover.mockRejectedValue(new Error('db down'));
        const response = await get();
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/`);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'error' });
    });

    it('redirects to next, signed out and with the cookie cleared, when issuing the session throws', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        mocks.issueWebSession.mockRejectedValue(new Error('db down'));
        const response = await get();
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toContain(`${COOKIE_NAME}=;`);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'error' });
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('db down');
    });

    it('issues no session cookie when the continued session was revoked', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed());
        mocks.issueWebSession.mockResolvedValue(false);
        const response = await get();
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).not.toMatch(/site_auth/);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'stale_session' });
        expect(mocks.logEvent).not.toHaveBeenCalledWith('info', 'accounts.carryover.redeemed', expect.anything());
    });

    it('does not claim anything on the old host', async () => {
        const response = await get(RAW_NONCE, OLD_HOST);
        expect(mocks.claimCarryover).not.toHaveBeenCalled();
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/`);
    });

    it('re-validates the stored next path', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed({ nextPath: '//evil.example.com' }));
        const response = await get();
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/`);
    });

    it('never logs the code, nonce or path', async () => {
        mocks.claimCarryover.mockResolvedValue(claimed({ nextPath: '/secret-path' }));
        await get();
        await get('wrong');
        mocks.claimCarryover.mockResolvedValue({ ok: false, reason: 'used' });
        await get();
        const text = loggedText();
        for (const secret of ['the-code', RAW_NONCE, hashCarryoverSecret(RAW_NONCE), '/secret-path']) {
            expect(text).not.toContain(secret);
        }
    });
});
