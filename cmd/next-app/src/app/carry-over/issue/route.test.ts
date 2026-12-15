import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    getCurrentSession: vi.fn(async () => null as { id: string; sessionVersion: number } | null),
    createCarryover: vi.fn(async () => 'raw-code'),
    verifySiteToken: vi.fn(() => ({ sites: [], roles: [], sid: 'old-sid', orig_iat: 1234 }) as unknown),
    logEvent: vi.fn(),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: mocks.getCurrentSession }));
vi.mock('@/lib/auth-jwt', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/auth-jwt')>();
    return { ...actual, verifySiteToken: mocks.verifySiteToken };
});
vi.mock('@/lib/accounts/session-carryover-repo', () => ({ createCarryover: mocks.createCarryover }));
vi.mock('@/lib/observability', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/lib/observability')>();
    return { ...actual, logEvent: mocks.logEvent };
});

import { GET } from './route';

const NEW_HOST = 'https://beta.gridsquirrel.app';
const OLD_HOST = 'https://pwusagebeta.fm.rodeo';
const NONCE = 'a'.repeat(64);

function get(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> {
    return GET(new NextRequest(url, { headers, method })) as Promise<Response>;
}

describe('GET /carry-over/issue', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('NEXT_PUBLIC_APP_URL', NEW_HOST);
        vi.stubEnv('LEGACY_APP_URL', OLD_HOST);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('does nothing when the move is off', async () => {
        vi.stubEnv('LEGACY_APP_URL', '');
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`);
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${OLD_HOST}/x`);
        expect(mocks.createCarryover).not.toHaveBeenCalled();
    });

    it('stores a code for the session and hands it to the new host', async () => {
        mocks.getCurrentSession.mockResolvedValueOnce({ id: 'user-1', sessionVersion: 7 });
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`, { cookie: 'site_auth=tok' });
        expect(mocks.verifySiteToken).toHaveBeenCalledWith('tok');
        expect(mocks.createCarryover).toHaveBeenCalledWith({
            userId: 'user-1', sessionVersion: 7, nonceHash: NONCE, nextPath: '/x', sessionId: 'old-sid', originalIat: 1234,
        });
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/carry-over/finish?code=raw-code`);
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
        const issued = mocks.logEvent.mock.calls.find(call => call[1] === 'accounts.carryover.issued');
        expect(issued).toBeDefined();
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('raw-code');
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain(NONCE);
    });

    it('sends a signed-out browser on without a code', async () => {
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.createCarryover).not.toHaveBeenCalled();
        expect(mocks.logEvent).toHaveBeenCalledWith('info', 'accounts.carryover.rejected', { reason: 'no_session' });
    });

    it('clears a dead site_auth cookie, so later old-host visits skip the carry-over round trip', async () => {
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`, { cookie: 'site_auth=revoked' });
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        const cleared = response.headers.getSetCookie().find(c => c.startsWith('site_auth=;'));
        expect(cleared).toBeDefined();
        expect(cleared).toMatch(/Max-Age=0/i);
        expect(cleared).toMatch(/Path=\//i);
    });

    it('sets no cookie for a browser that had none', async () => {
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`);
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it.each([
        ['a HEAD request', {}, 'HEAD'],
        ['a subresource (sec-fetch-mode: no-cors)', { 'sec-fetch-mode': 'no-cors' }, 'GET'],
        ['a prefetch', { 'sec-purpose': 'prefetch' }, 'GET'],
    ])('stores no code for %s', async (_label, headers, method) => {
        mocks.getCurrentSession.mockResolvedValue({ id: 'user-1', sessionVersion: 7 });
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`,
            { ...headers, cookie: 'site_auth=tok' }, method);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.createCarryover).not.toHaveBeenCalled();
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it.each([
        ['the session check', () => mocks.getCurrentSession.mockRejectedValueOnce(new Error('db down'))],
        ['storing the code', () => {
            mocks.getCurrentSession.mockResolvedValueOnce({ id: 'user-1', sessionVersion: 7 });
            mocks.createCarryover.mockRejectedValueOnce(new Error('db down'));
        }],
    ])('goes on to next, signed out, when %s throws', async (_label, arrange) => {
        arrange();
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`);
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.logEvent).toHaveBeenCalledWith('warn', 'accounts.carryover.rejected', { reason: 'error' });
        expect(JSON.stringify(mocks.logEvent.mock.calls)).not.toContain('db down');
    });

    it('creates nothing for a malformed nonce', async () => {
        mocks.getCurrentSession.mockResolvedValue({ id: 'user-1', sessionVersion: 7 });
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=zz&next=%2Fx`);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.createCarryover).not.toHaveBeenCalled();
    });

    it('creates nothing when called on the new host', async () => {
        mocks.getCurrentSession.mockResolvedValue({ id: 'user-1', sessionVersion: 7 });
        const response = await get(`${NEW_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(mocks.createCarryover).not.toHaveBeenCalled();
    });

    it('never takes the redirect host from request headers', async () => {
        mocks.getCurrentSession.mockResolvedValueOnce({ id: 'user-1', sessionVersion: 7 });
        const response = await get(`${OLD_HOST}/carry-over/issue?nonce=${NONCE}&next=%2Fx`, {
            'x-forwarded-host': 'evil.example.com',
            host: 'evil.example.com',
        });
        expect(new URL(response.headers.get('location') ?? '').origin).toBe(NEW_HOST);
    });
});
