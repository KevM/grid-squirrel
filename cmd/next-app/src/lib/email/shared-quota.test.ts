import { describe, expect, it } from 'vitest';
import { sharedQuota, type SharedUsage } from './shared-quota';

const now = new Date('2026-12-31T23:59:59Z');
const asOfMs = now.getTime();
const split = {
    source: 'split', asOfMs,
    production: { day: 75, month: 2100 },
    beta: { day: 5, month: 200 },
    other: { day: 0, month: 0 },
} satisfies SharedUsage;

function provider(day: number, month: number, at = now) {
    return sharedQuota({ source: 'provider', asOfMs, total: { day, month } }, at);
}

describe('shared transactional quota', () => {
    it('includes beta and all other senders in both windows', () => {
        expect(sharedQuota(split, now)).toEqual(provider(80, 2300));
        expect(sharedQuota({ ...split, other: { day: 25, month: 100 } }, now))
            .toEqual(provider(105, 2400));
    });

    it('replaces snapshots after a throttled send and repeated polling', () => {
        const afterRetry = { ...split, beta: { day: 6, month: 201 } };
        expect(sharedQuota(split, now)).toEqual(provider(80, 2300));
        for (let poll = 0; poll < 2; poll++) {
            expect(sharedQuota(afterRetry, now)).toEqual(provider(81, 2301));
        }
    });

    it.each([
        [79, 2399, 'ok', 'ok', false],
        [80, 2399, 'warning', 'ok', true],
        [1, 2400, 'ok', 'warning', true],
        [99, 2999, 'warning', 'warning', true],
        [100, 2999, 'exhausted', 'warning', true],
        [0, 3000, 'ok', 'exhausted', true],
        [105, 3001, 'exhausted', 'exhausted', true],
    ] as const)('checks %i daily and %i monthly', (day, month, daily, monthly, warn) => {
        expect(provider(day, month)).toEqual({
            status: 'known', warn,
            day: { used: day, status: daily, remaining: Math.max(0, 100 - day) },
            month: { used: month, status: monthly, remaining: Math.max(0, 3000 - month) },
        });
    });

    it('requires fresh complete coverage, including explicitly zero other usage', () => {
        const unknown = { status: 'unknown', warn: true };
        expect(sharedQuota(null, now)).toEqual(unknown);
        // Simulate incomplete external input at the adapter boundary.
        expect(sharedQuota({ ...split, beta: undefined } as unknown as SharedUsage, now)).toEqual(unknown);
        expect(sharedQuota({ ...split, asOfMs: asOfMs + 1 }, now)).toEqual(unknown);
        expect(sharedQuota({ ...split, asOfMs: asOfMs - 900_000 }, now).status).toBe('known');
        expect(sharedQuota({ ...split, asOfMs: asOfMs - 900_001 }, now)).toEqual(unknown);
        expect(sharedQuota({ ...split, beta: { day: -1, month: 1 } }, now)).toEqual(unknown);
        expect(provider(1.5, 5)).toEqual(unknown);
        expect(provider(5, 4)).toEqual(unknown);
        expect(provider(0, NaN)).toEqual(unknown);
    });

    it('requires a new snapshot at UTC midnight even one second later', () => {
        const midnight = new Date(asOfMs + 1000);
        expect(provider(100, 3000, midnight)).toEqual({ status: 'unknown', warn: true });
        expect(sharedQuota({ source: 'provider', asOfMs: midnight.getTime(), total: { day: 0, month: 0 } }, midnight))
            .toMatchObject({ status: 'known', warn: false });
    });
});
