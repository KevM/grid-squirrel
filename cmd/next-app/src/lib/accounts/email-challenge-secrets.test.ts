import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ randomInt: vi.fn() }));
vi.mock('node:crypto', async (importOriginal) => {
    const actual = await importOriginal<typeof import('node:crypto')>();
    mocks.randomInt.mockImplementation(actual.randomInt);
    return { ...actual, randomInt: mocks.randomInt };
});

import { getAuthSecret } from '@/lib/auth-jwt';
import { generateChallengeSecrets, hashChallengeSecret } from './email-challenge-secrets';

describe('generateChallengeSecrets', () => {
    beforeEach(() => {
        mocks.randomInt.mockClear();
    });

    it('a code is six digits and zero-padded', () => {
        mocks.randomInt.mockReturnValueOnce(42);
        expect(generateChallengeSecrets().code).toBe('000042');

        for (let i = 0; i < 200; i++) {
            expect(generateChallengeSecrets().code).toMatch(/^\d{6}$/);
        }
    });

    it('a code is drawn uniformly from 000000 to 999999', () => {
        generateChallengeSecrets();
        expect(mocks.randomInt).toHaveBeenCalledWith(0, 1_000_000);
    });

    it('a link token is 32 random bytes in base64url', () => {
        const { linkToken } = generateChallengeSecrets();
        expect(linkToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(Buffer.from(linkToken, 'base64url')).toHaveLength(32);
    });
});

describe('hashChallengeSecret', () => {
    it('is HMAC-SHA256 of email-challenge:challengeId:secret keyed with AUTH_SECRET, hex encoded', () => {
        const expected = createHmac('sha256', getAuthSecret()).update('email-challenge:challenge-1:123456').digest('hex');
        expect(hashChallengeSecret('challenge-1', '123456')).toBe(expected);
    });

    it('binds the hash to the challenge, so one secret does not match another challenge', () => {
        expect(hashChallengeSecret('challenge-1', '123456')).not.toBe(hashChallengeSecret('challenge-2', '123456'));
    });
});
