import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ query: vi.fn(), log: vi.fn(), record: vi.fn() }));

vi.mock('@/lib/db', () => ({ pool: { query: mocks.query } }));
vi.mock('@/lib/observability', () => ({
    logEvent: mocks.log,
    recordAuthLimit: mocks.record,
    errorFields: (error: unknown) => ({ error: String(error) }),
}));

import { checkAuthRateLimit, requestIp } from './auth-rate-limit';

const address = 'rider@example.com';
const now = new Date('2026-12-14T12:00:00Z');

function counterRow(count: number, windowStart: Date) {
    return { rows: [{ count, window_start: windowStart }] };
}

describe('checkAuthRateLimit', () => {
    beforeEach(() => {
        mocks.query.mockReset();
        mocks.log.mockReset();
    });

    it('the sixth send to one address in an hour is refused with the seconds left in the window', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(6, new Date(+now - 15_000)));

        await expect(checkAuthRateLimit('send_per_address', address, now)).resolves.toEqual({
            allowed: false,
            reason: 'rate_limited',
            retryAfterSeconds: 3585,
        });
        expect(mocks.record).toHaveBeenCalledWith({ limit: 'send_per_address' });
    });

    it('the fifth send to one address in an hour is still allowed', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(5, new Date(+now - 15_000)));

        await expect(checkAuthRateLimit('send_per_address', address, now)).resolves.toEqual({ allowed: true });
    });

    it('buckets never contain the raw address', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(1, now));

        await checkAuthRateLimit('send_per_address', address, now);

        const [, params] = mocks.query.mock.calls[0];
        expect(params[0]).toMatch(/^send_per_address:[0-9a-f]{64}$/);
        expect(params[0]).toBe(`send_per_address:${createHash('sha256').update(address).digest('hex')}`);
        expect(JSON.stringify(mocks.query.mock.calls)).not.toContain(address);
    });

    it('the 61st passkey options request from one IP in an hour is refused; the 60th is allowed', async () => {
        mocks.query.mockResolvedValueOnce(counterRow(60, new Date(+now - 15_000)));
        await expect(checkAuthRateLimit('passkey_options_per_ip', '203.0.113.7', now)).resolves.toEqual({ allowed: true });

        mocks.query.mockResolvedValueOnce(counterRow(61, new Date(+now - 15_000)));
        await expect(checkAuthRateLimit('passkey_options_per_ip', '203.0.113.7', now)).resolves.toMatchObject({
            allowed: false, reason: 'rate_limited',
        });
    });

    it.each([
        ['passkey_verify_per_ip', 30],
        ['passkey_registration_per_account', 40],
    ] as const)('enforces the hourly limit for %s', async (limit, maximum) => {
        mocks.query.mockResolvedValueOnce(counterRow(maximum, now)).mockResolvedValueOnce(counterRow(maximum + 1, now));
        expect(await checkAuthRateLimit(limit, 'subject', now)).toEqual({ allowed: true });
        expect(await checkAuthRateLimit(limit, 'subject', now)).toMatchObject({ allowed: false, reason: 'rate_limited' });
    });

    it('a missing AuthRateLimit table lets the request through', async () => {
        mocks.query.mockRejectedValueOnce(Object.assign(new Error('relation "AuthRateLimit" does not exist'), { code: '42P01' }));

        await expect(checkAuthRateLimit('verify_per_ip', '203.0.113.7', now)).resolves.toEqual({ allowed: true });
        expect(mocks.log).toHaveBeenCalledWith('error', 'auth_rate_limit.error',
            expect.objectContaining({ outcome: 'bypassed', limit: 'verify_per_ip' }));
    });

    it('any other database error refuses with unavailable', async () => {
        mocks.query.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'));

        await expect(checkAuthRateLimit('verify_per_ip', '203.0.113.7', now)).resolves.toEqual({
            allowed: false,
            reason: 'unavailable',
            retryAfterSeconds: 5,
        });
        expect(JSON.stringify(mocks.log.mock.calls)).not.toContain('203.0.113.7');
    });
});

describe('requestIp', () => {
    it('prefers x-real-ip', () => {
        const request = new Request('https://example.com', {
            headers: { 'x-real-ip': '198.51.100.4', 'x-forwarded-for': '203.0.113.9, 10.0.0.1' },
        });

        expect(requestIp(request)).toBe('198.51.100.4');
    });

    it('falls back to the first x-forwarded-for entry', () => {
        const request = new Request('https://example.com', { headers: { 'x-forwarded-for': ' 203.0.113.9 , 10.0.0.1' } });

        expect(requestIp(request)).toBe('203.0.113.9');
    });

    it('returns unknown when no address header is present', () => {
        expect(requestIp(new Request('https://example.com'))).toBe('unknown');
    });
});
