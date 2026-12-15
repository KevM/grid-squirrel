import { describe, expect, it, vi } from 'vitest';

const { query } = vi.hoisted(() => ({ query: vi.fn() }));
vi.mock('@/lib/db', () => ({ pool: { query } }));
import { claimCarryover, createCarryover, hashCarryoverSecret, newCarryoverSecret } from './session-carryover-repo';

describe('session identity columns', () => {
    it('createCarryover stores the session id and original issue time', async () => {
        query.mockResolvedValue({ rows: [] });
        await createCarryover({ userId: 'u', sessionVersion: 1, nonceHash: 'n', nextPath: '/', sessionId: 'sid-1', originalIat: 1000 });
        const insert = query.mock.calls.find(call => String(call[0]).includes('INSERT'));
        expect(insert?.[1]).toEqual([expect.any(String), 'n', 'u', 1, '/', 'sid-1', 1000]);
    });

    it('claimCarryover returns the session id and original issue time as a number', async () => {
        query.mockResolvedValue({ rows: [{ user_id: 'u', session_version: 1, nonce_hash: 'n', next_path: '/', session_id: 'sid-1', original_iat: '1000' }] });
        expect(await claimCarryover('code')).toEqual({
            ok: true, userId: 'u', sessionVersion: 1, nonceHash: 'n', nextPath: '/', sessionId: 'sid-1', originalIat: 1000,
        });
    });

    it('claimCarryover returns nulls for a row without them', async () => {
        query.mockResolvedValue({ rows: [{ user_id: 'u', session_version: 1, nonce_hash: 'n', next_path: '/', session_id: null, original_iat: null }] });
        expect(await claimCarryover('code')).toMatchObject({ ok: true, sessionId: null, originalIat: null });
    });
});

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
