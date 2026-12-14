import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { GRIDSQUIRREL_TESLA_PUBLIC_KEY } from './tesla-public-keys/gridsquirrel';
import { PWUSAGE_TESLA_PUBLIC_KEY } from './tesla-public-keys/pwusage';
import { teslaAppForHost, teslaPublicKeyPem } from './tesla-public-keys';

describe('teslaAppForHost', () => {
    it('maps each production host to its app', () => {
        expect(teslaAppForHost('pwusage.fm.rodeo')).toBe('tesla:pwusage');
        expect(teslaAppForHost('gridsquirrel.app')).toBe('tesla:gridsquirrel');
    });

    it('ignores case and port', () => {
        expect(teslaAppForHost('PWUSAGE.FM.RODEO:443')).toBe('tesla:pwusage');
    });

    it('returns undefined for unknown or missing hosts', () => {
        expect(teslaAppForHost('example.vercel.app')).toBeUndefined();
        expect(teslaAppForHost(null)).toBeUndefined();
    });
});

describe('teslaPublicKeyPem', () => {
    it('pwusage key is unchanged', () => {
        expect(createHash('sha256').update(PWUSAGE_TESLA_PUBLIC_KEY).digest('hex')).toBe(
            'e116adb4ae02b794d1851c7001c4a9d2451d1ef16b8630357c52ea762fcecc91',
        );
        expect(teslaPublicKeyPem('tesla:pwusage')).toBe(PWUSAGE_TESLA_PUBLIC_KEY);
    });

    it('serves the gridsquirrel key, distinct from pwusage', () => {
        expect(GRIDSQUIRREL_TESLA_PUBLIC_KEY).toMatch(
            /^-----BEGIN PUBLIC KEY-----\n[\s\S]+\n-----END PUBLIC KEY-----\n$/,
        );
        expect(GRIDSQUIRREL_TESLA_PUBLIC_KEY).not.toBe(PWUSAGE_TESLA_PUBLIC_KEY);
        expect(teslaPublicKeyPem('tesla:gridsquirrel')).toBe(GRIDSQUIRREL_TESLA_PUBLIC_KEY);
    });
});
