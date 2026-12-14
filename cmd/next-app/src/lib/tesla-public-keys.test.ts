import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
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
    it('pwusage.pem is unchanged', () => {
        const bytes = readFileSync(new URL('./tesla-public-keys/pwusage.pem', import.meta.url));
        expect(createHash('sha256').update(bytes).digest('hex')).toBe(
            'e116adb4ae02b794d1851c7001c4a9d2451d1ef16b8630357c52ea762fcecc91',
        );
        expect(teslaPublicKeyPem('tesla:pwusage')).toBe(bytes.toString('utf8'));
    });

    it('has no key for gridsquirrel until one is committed', () => {
        expect(teslaPublicKeyPem('tesla:gridsquirrel')).toBeUndefined();
    });
});
