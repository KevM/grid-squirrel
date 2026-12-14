import { afterEach, describe, expect, it, vi } from 'vitest';
import { mayEmail } from './email-config';

describe('mayEmail', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('production may email anyone', () => {
        vi.stubEnv('VERCEL_ENV', 'production');
        vi.stubEnv('EMAIL_ALLOWLIST', '');
        expect(mayEmail('anyone@example.org')).toBe(true);
    });

    it('preview, local and unset VERCEL_ENV email only the allowlist', () => {
        for (const env of ['preview', 'development', '']) {
            vi.stubEnv('VERCEL_ENV', env);
            vi.stubEnv('EMAIL_ALLOWLIST', ' Tester@Example.com ,other@example.com');
            expect(mayEmail('tester@example.com')).toBe(true);
            expect(mayEmail('  TESTER@example.COM ')).toBe(true);
            expect(mayEmail('someone@example.org')).toBe(false);
        }
    });

    it('an unset or empty allowlist emails nobody outside production', () => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('EMAIL_ALLOWLIST', '');
        expect(mayEmail('tester@example.com')).toBe(false);
    });

    it('a multi-recipient string never matches an allowlist entry', () => {
        vi.stubEnv('VERCEL_ENV', 'preview');
        vi.stubEnv('EMAIL_ALLOWLIST', 'tester@example.com');
        expect(mayEmail('tester@example.com, someone@example.org')).toBe(false);
        expect(mayEmail('tester@example.com;someone@example.org')).toBe(false);
    });
});
