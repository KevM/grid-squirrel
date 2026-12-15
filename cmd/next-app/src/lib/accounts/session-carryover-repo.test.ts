import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ pool: { query: vi.fn() } }));
import { hashCarryoverSecret, newCarryoverSecret } from './session-carryover-repo';

describe('carryover secrets', () => {
    it('hashCarryoverSecret is the sha256 hex digest of the secret', () => {
        expect(hashCarryoverSecret('abc')).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    });

    it('newCarryoverSecret is 32 random bytes as unpadded base64url (43 characters)', () => {
        const secret = newCarryoverSecret();
        expect(secret).toMatch(/^[A-Za-z0-9_-]{43}$/);
        expect(newCarryoverSecret()).not.toBe(secret);
    });
});
