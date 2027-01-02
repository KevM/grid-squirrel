import { TeslaRateLimitError } from './tesla-fleet-errors';
import { describe, expect, it } from 'vitest';
import { fleetRetryDelay } from './tesla-rate-limit';

describe('Fleet retry budget', () => {
    const now = Date.UTC(2026, 0, 1);
    it.each([
        [null, 1000, 60000, 'fallback'],
        ['1.5', 1500, 60000, 'fallback'],
        ['-5', 0, 60000, 'fallback'],
        ['120', 60000, 120000, 'header'],
        ['90000', 60000, 86400000, 'header'],
        [new Date(now + 75000).toUTCString(), 60000, 75000, 'header'],
        [new Date(now - 1000).toUTCString(), 0, 0, 'header'],
    ] as const)('distinguishes sleep and surfaced deadline for %s', (header, sleep, wait, source) => {
        expect(fleetRetryDelay(header, undefined, 0, now)).toBe(sleep);
        expect(fleetRetryDelay(header, 'retry', 1, now)).toBe(sleep);
        for (const [mode, attempts] of [['surface', 0], ['retry', 2]] as const) {
            expect(() => fleetRetryDelay(header, mode, attempts, now)).toThrow(
                expect.objectContaining({
                    name: TeslaRateLimitError.name,
                    retryAt: new Date(now + wait),
                    retryAfterSource: source,
                }),
            );
        }
    });
});
