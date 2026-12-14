import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    consentTeslaApp,
    parseTeslaAppId,
    teslaAppCredentials,
    teslaAppSecret,
} from './tesla-apps';

afterEach(() => {
    vi.unstubAllEnvs();
});

describe('teslaAppCredentials', () => {
    it('maps tesla:pwusage to the existing env names', () => {
        vi.stubEnv('PUBLIC_TESLA_OAUTH_CLIENT_ID', ' old-id ');
        vi.stubEnv('TESLA_OAUTH_SECRET', 'old-secret');

        expect(teslaAppCredentials('tesla:pwusage')).toEqual({
            clientId: 'old-id',
            clientSecret: 'old-secret',
        });
    });

    it('maps tesla:gridsquirrel to its own env names', () => {
        vi.stubEnv('TESLA_GRIDSQUIRREL_CLIENT_ID', 'new-id');
        vi.stubEnv('TESLA_GRIDSQUIRREL_SECRET', 'new-secret');

        expect(teslaAppCredentials('tesla:gridsquirrel')).toEqual({
            clientId: 'new-id',
            clientSecret: 'new-secret',
        });
    });

    it('missing secret throws by name', () => {
        vi.stubEnv('TESLA_GRIDSQUIRREL_CLIENT_ID', 'new-id');
        vi.stubEnv('TESLA_GRIDSQUIRREL_SECRET', '');

        expect(() => teslaAppCredentials('tesla:gridsquirrel')).toThrow(/TESLA_GRIDSQUIRREL_SECRET/);
    });
});

describe('parseTeslaAppId', () => {
    it('accepts the two known app ids', () => {
        expect(parseTeslaAppId('tesla:pwusage')).toBe('tesla:pwusage');
        expect(parseTeslaAppId('tesla:gridsquirrel')).toBe('tesla:gridsquirrel');
    });

    it('rejects unknown app ids', () => {
        expect(parseTeslaAppId('tesla:other')).toBeUndefined();
        expect(parseTeslaAppId(null)).toBeUndefined();
        expect(parseTeslaAppId('')).toBeUndefined();
    });
});

describe('consentTeslaApp', () => {
    it('defaults to pwusage when TESLA_CONSENT_APP is unset', () => {
        vi.stubEnv('TESLA_CONSENT_APP', '');

        expect(consentTeslaApp()).toBe('tesla:pwusage');
    });

    it('honours the switch', () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'tesla:gridsquirrel');

        expect(consentTeslaApp()).toBe('tesla:gridsquirrel');
    });

    it('throws on an unrecognised value', () => {
        vi.stubEnv('TESLA_CONSENT_APP', 'gridsquirrel');

        expect(() => consentTeslaApp()).toThrow(/Unknown TESLA_CONSENT_APP/);
    });
});

describe('teslaAppSecret', () => {
    it('returns the trimmed secret, or undefined when unset or blank, without throwing', () => {
        vi.stubEnv('TESLA_OAUTH_SECRET', ' old-secret ');
        expect(teslaAppSecret('tesla:pwusage')).toBe('old-secret');
        vi.stubEnv('TESLA_GRIDSQUIRREL_SECRET', '  ');
        expect(teslaAppSecret('tesla:gridsquirrel')).toBeUndefined();
    });
});
