import { generateKeyPairSync } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { verifyTrmnlToken } from './trmnl-auth';

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
vi.mock('jwks-rsa', () => ({
    default: () => ({
        getSigningKey(_kid: string, callback: (error: null, key: { getPublicKey: () => string }) => void) {
            callback(null, { getPublicKey: () => publicKey.export({ type: 'spki', format: 'pem' }).toString() });
        },
    }),
}));

beforeEach(() => { vi.stubEnv('TRMNL_CLIENT_ID', 'grid'); });
afterEach(() => { vi.unstubAllEnvs(); });

function sign(overrides: jwt.JwtPayload = {}, keyid = 'fixture') {
    const claims = { sub: 'display', aud: 'grid', exp: Math.floor(Date.now() / 1000) + 120, ...overrides };
    return jwt.sign(Object.fromEntries(Object.entries(claims).filter(([, value]) => value !== undefined)),
        privateKey, { algorithm: 'RS256', keyid });
}

it('accepts a current token for this plugin and display', async () => {
    await expect(verifyTrmnlToken(sign(), 'display')).resolves.toMatchObject({ sub: 'display', aud: 'grid' });
});

it.each([{ aud: 'other' }, { aud: undefined }, { sub: 'other' }, { exp: 1 }, { exp: undefined }])(
    'rejects invalid claims %j', async claims => {
        await expect(verifyTrmnlToken(sign(claims), 'display')).rejects.toThrow();
    },
);

it('fails closed without a key ID or configured audience', async () => {
    await expect(verifyTrmnlToken(sign({}, ''), 'display')).rejects.toThrow();
    vi.stubEnv('TRMNL_CLIENT_ID', '');
    await expect(verifyTrmnlToken(sign(), 'display')).rejects.toThrow();
});
