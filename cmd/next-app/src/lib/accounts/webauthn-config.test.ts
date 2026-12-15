import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { passkeysAvailable, passkeysAvailableForHost, webauthnRelyingParty } from './webauthn-config';

const request = (host?: string) => new Request('https://app.example.com/x', host ? { headers: { host } } : {});

describe('webauthn config', () => {
    beforeEach(() => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
        vi.stubEnv('WEBAUTHN_RP_ID', 'app.example.com');
    });
    afterEach(() => vi.unstubAllEnvs());

    it('derives the origin from the RP ID', () => {
        expect(webauthnRelyingParty()).toEqual({ rpId: 'app.example.com', origin: 'https://app.example.com', rpName: 'Grid Squirrel' });
    });

    it('is null when WEBAUTHN_RP_ID is unset', () => {
        vi.stubEnv('WEBAUTHN_RP_ID', '');
        expect(webauthnRelyingParty()).toBeNull();
        expect(passkeysAvailable(request('app.example.com'))).toBe(false);
    });

    it('needs the switch on', () => {
        vi.stubEnv('ACCOUNTS_SIGN_IN', '');
        expect(passkeysAvailable(request('app.example.com'))).toBe(false);
    });

    it('compares the host exactly, ignoring port and case', () => {
        expect(passkeysAvailable(request('app.example.com'))).toBe(true);
        expect(passkeysAvailable(request('APP.Example.com:3000'))).toBe(true);
        expect(passkeysAvailable(request('beta.example.com'))).toBe(false);
        expect(passkeysAvailable(request('evil-app.example.com'))).toBe(false);
        expect(passkeysAvailable(request('app.example.com.evil.net'))).toBe(false);
        expect(passkeysAvailable(request())).toBe(false);
    });

    it('answers for a bare host header the same way', () => {
        expect(passkeysAvailableForHost('app.example.com:3000')).toBe(true);
        expect(passkeysAvailableForHost('beta.example.com')).toBe(false);
        expect(passkeysAvailableForHost(null)).toBe(false);
    });
});
