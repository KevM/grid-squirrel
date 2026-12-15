import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountEmailOrigin } from './account-email-origin';

describe('accountEmailOrigin', () => {
    const request = new NextRequest('https://untrusted.example.com/');
    afterEach(() => vi.unstubAllEnvs());

    it.each(['', 'invalid', 'http://app.example.com', 'https://user:pass@app.example.com', 'file:///tmp'])(
        'rejects unsafe production configuration %j without trusting the request host', value => {
            vi.stubEnv('NODE_ENV', 'production');
            vi.stubEnv('NEXT_PUBLIC_APP_URL', value);
            expect(accountEmailOrigin(request)).toBeNull();
        },
    );

    it('uses only the configured origin in production', () => {
        vi.stubEnv('NODE_ENV', 'production');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example.com:444/path?query');
        expect(accountEmailOrigin(request)).toBe('https://app.example.com:444');
    });

    it('allows a local development server without configuration', () => {
        vi.stubEnv('NODE_ENV', 'development');
        vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
        expect(accountEmailOrigin(new NextRequest('http://localhost:5173/'))).toBe('http://localhost:5173');
    });
});
