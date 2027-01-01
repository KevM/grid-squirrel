import { afterEach, describe, expect, it, vi } from 'vitest';
import { backfillTrmnlTokens } from './trmnl-token-backfill';
import { decryptSecret, encryptSecret } from '@/lib/token-crypto';

describe('TRMNL token backfill', () => {
    afterEach(() => vi.unstubAllEnvs());
    it('encrypts legacy tokens, rotates old keys and guards against concurrent changes', async () => {
        const old = Buffer.alloc(32, 1).toString('base64');
        const current = Buffer.alloc(32, 2).toString('base64');
        vi.stubEnv('TOKEN_ENCRYPTION_KEYS', `old:${old}`);
        const oldToken = encryptSecret('refresh', 'TrmnlInstallation:refresh_token');
        vi.stubEnv('TOKEN_ENCRYPTION_KEYS', `new:${current},old:${old}`);
        vi.stubEnv('TOKEN_FINGERPRINT_KEY', Buffer.alloc(32, 3).toString('base64'));
        const query = vi.fn().mockResolvedValueOnce({ rows: [{ id: 1, access_token: 'bearer', refresh_token: oldToken, access_token_fp: null }] })
            .mockResolvedValueOnce({ rows: [], rowCount: 1 });
        expect(await backfillTrmnlTokens({ query })).toEqual({ scanned: 1, updated: 1, raced: 0 });
        const [sql, values] = query.mock.calls[1];
        expect(sql).toContain('IS NOT DISTINCT FROM');
        expect(values[0]).toMatch(/^enc:v1:new:/);
        expect(decryptSecret(values[0], 'TrmnlInstallation:access_token')).toBe('bearer');
        expect(decryptSecret(values[1], 'TrmnlInstallation:refresh_token')).toBe('refresh');
        expect(values[4]).toBe('bearer');
        expect(values[5]).toBe(oldToken);
    });
});
