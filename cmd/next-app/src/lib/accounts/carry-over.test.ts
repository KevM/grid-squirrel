import { describe, expect, it } from 'vitest';
import { carryoverNext, carryoverNonceCookieName } from './carry-over';

describe('carryoverNext', () => {
    it('keeps a same-site path with its query', () => {
        expect(carryoverNext('/a?b=1')).toBe('/a?b=1');
    });

    it.each([
        ['protocol-relative', '//evil.example.com'],
        ['absolute', 'https://evil.example.com'],
        ['null', null],
        ['too long', '/' + 'a'.repeat(3072)],
    ])('falls back to / for %s', (_label, value) => {
        expect(carryoverNext(value)).toBe('/');
    });

    it('allows a path of exactly the maximum length', () => {
        const path = '/' + 'a'.repeat(3071);
        expect(carryoverNext(path)).toBe(path);
    });

    it('names the nonce cookie per flow from the first 8 hex of the nonce hash', () => {
        expect(carryoverNonceCookieName('0123456789abcdef'.repeat(4))).toBe('carryover_nonce_01234567');
    });
});
