import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const mocks = vi.hoisted(() => ({
    getCurrentSession: vi.fn(async () => null as { id: string; sessionVersion: number } | null),
}));

vi.mock('@/lib/auth-checks', () => ({ getCurrentSession: mocks.getCurrentSession }));

import { hashCarryoverSecret } from '@/lib/accounts/session-carryover-repo';
import { GET } from './route';

const NEW_HOST = 'https://beta.gridsquirrel.app';
const OLD_HOST = 'https://pwusagebeta.fm.rodeo';

function get(url: string, headers: Record<string, string> = {}, method = 'GET'): Promise<Response> {
    return GET(new NextRequest(url, { headers, method })) as Promise<Response>;
}

describe('GET /carry-over/start', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        vi.stubEnv('NEXT_PUBLIC_APP_URL', NEW_HOST);
        vi.stubEnv('LEGACY_APP_URL', OLD_HOST);
    });
    afterEach(() => vi.unstubAllEnvs());

    it('does nothing when the move is off', async () => {
        vi.stubEnv('LEGACY_APP_URL', '');
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`);
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(mocks.getCurrentSession).not.toHaveBeenCalled();
    });

    it('sets the nonce cookie and asks the old host to vouch', async () => {
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`);
        expect(response.status).toBe(307);
        const cookie = response.headers.get('set-cookie') ?? '';
        const [, suffix = '', raw = ''] = /carryover_nonce_([a-f0-9]{8})=([^;]+)/.exec(cookie) ?? [];
        expect(raw).not.toBe('');
        expect(hashCarryoverSecret(raw).startsWith(suffix)).toBe(true);
        expect(cookie).toMatch(/HttpOnly/i);
        expect(cookie).toMatch(/SameSite=lax/i);
        expect(cookie).toMatch(/Max-Age=120/i);
        expect(cookie).toMatch(/Path=\/carry-over/i);
        const location = new URL(response.headers.get('location') ?? '');
        expect(location.origin).toBe(OLD_HOST);
        expect(location.pathname).toBe('/carry-over/issue');
        expect(location.searchParams.get('nonce')).toMatch(/^[a-f0-9]{64}$/);
        expect(location.searchParams.get('nonce')).toBe(hashCarryoverSecret(raw));
        expect(location.searchParams.get('next')).toBe('/x');
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    });

    it.each([
        ['a HEAD request', {}, 'HEAD'],
        ['a prefetch', { 'sec-purpose': 'prefetch' }, 'GET'],
        ['a router prefetch', { 'next-router-prefetch': '1' }, 'GET'],
    ])('plants no nonce cookie for %s', async (_label, headers, method) => {
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`, headers, method);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(mocks.getCurrentSession).not.toHaveBeenCalled();
    });

    it('stops planting nonce cookies once 5 are pending, and clears them', async () => {
        const pending = ['a1a1a1a1', 'b2b2b2b2', 'c3c3c3c3', 'd4d4d4d4', 'e5e5e5e5'];
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`, {
            cookie: pending.map(suffix => `carryover_nonce_${suffix}=v`).join('; '),
        });
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        const setCookies = response.headers.getSetCookie();
        expect(setCookies).toHaveLength(5);
        for (const suffix of pending) {
            expect(setCookies.some(c => c.startsWith(`carryover_nonce_${suffix}=;`) && /Max-Age=0/i.test(c))).toBe(true);
        }
    });

    it('still starts a flow with 4 pending nonce cookies', async () => {
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`, {
            cookie: ['a1a1a1a1', 'b2b2b2b2', 'c3c3c3c3', 'd4d4d4d4'].map(s => `carryover_nonce_${s}=v`).join('; '),
        });
        expect(new URL(response.headers.get('location') ?? '').origin).toBe(OLD_HOST);
    });

    it('skips the round trip when already signed in', async () => {
        mocks.getCurrentSession.mockResolvedValueOnce({ id: 'user-1', sessionVersion: 1 });
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('gives two starts different cookie names, so restored tabs do not overwrite each other', async () => {
        const names = new Set<string>();
        for (let i = 0; i < 2; i++) {
            const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`);
            names.add(/(carryover_nonce_[a-f0-9]{8})=/.exec(response.headers.get('set-cookie') ?? '')?.[1] ?? '');
        }
        expect(names.size).toBe(2);
    });

    it('goes on to next, signed out, when the session check throws', async () => {
        mocks.getCurrentSession.mockRejectedValueOnce(new Error('db down'));
        const response = await get(`${NEW_HOST}/carry-over/start?next=%2Fx`);
        expect(response.status).toBe(307);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/x`);
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('sends a request that reached the old host to the new one', async () => {
        const response = await get(`${OLD_HOST}/carry-over/start?next=%2Fx`);
        expect(response.headers.get('location')).toBe(`${NEW_HOST}/carry-over/start?next=%2Fx`);
        expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('replaces an unsafe next with /', async () => {
        const response = await get(`${NEW_HOST}/carry-over/start?next=https%3A%2F%2Fevil.example.com`);
        const location = new URL(response.headers.get('location') ?? '');
        expect(location.searchParams.get('next')).toBe('/');
    });
});
