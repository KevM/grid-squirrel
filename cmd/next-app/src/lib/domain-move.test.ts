import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalAppOrigin, domainMoveActive, isLegacyHostRequest, legacyAppOrigin } from './domain-move';

afterEach(() => vi.unstubAllEnvs());

function env(values: { app?: string; legacy?: string; nodeEnv?: string }) {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', values.app ?? '');
    vi.stubEnv('LEGACY_APP_URL', values.legacy ?? '');
    if (values.nodeEnv) vi.stubEnv('NODE_ENV', values.nodeEnv);
}

describe('legacyAppOrigin', () => {
    it('returns the origin of LEGACY_APP_URL when it differs from the canonical origin', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo/' });
        expect(legacyAppOrigin()).toBe('https://pwusagebeta.fm.rodeo');
        expect(domainMoveActive()).toBe(true);
    });

    it('is null when LEGACY_APP_URL is unset', () => {
        env({ app: 'https://beta.gridsquirrel.app' });
        expect(legacyAppOrigin()).toBeNull();
        expect(domainMoveActive()).toBe(false);
    });

    it('is null when LEGACY_APP_URL carries credentials', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://u:p@old.example.com' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null for http in production', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'http://old.example.com', nodeEnv: 'production' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null when LEGACY_APP_URL is not a URL', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'not a url' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('is null when NEXT_PUBLIC_APP_URL is unset', () => {
        env({ legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(legacyAppOrigin()).toBeNull();
        expect(canonicalAppOrigin()).toBeNull();
    });

    it('is null when LEGACY_APP_URL equals NEXT_PUBLIC_APP_URL, so there is no redirect loop', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://beta.gridsquirrel.app/other' });
        expect(legacyAppOrigin()).toBeNull();
    });

    it('accepts http on localhost outside production', () => {
        env({ app: 'http://localhost:3000', legacy: 'http://localhost:3001', nodeEnv: 'test' });
        expect(legacyAppOrigin()).toBe('http://localhost:3001');
    });
});

describe('isLegacyHostRequest', () => {
    it('is true for the legacy host while the move is active', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(isLegacyHostRequest(new NextRequest('https://pwusagebeta.fm.rodeo/x'))).toBe(true);
    });

    it('is false for the new host', () => {
        env({ app: 'https://beta.gridsquirrel.app', legacy: 'https://pwusagebeta.fm.rodeo' });
        expect(isLegacyHostRequest(new NextRequest('https://beta.gridsquirrel.app/x'))).toBe(false);
    });

    it('is false for every host when the move is off', () => {
        env({ app: 'https://beta.gridsquirrel.app' });
        expect(isLegacyHostRequest(new NextRequest('https://pwusagebeta.fm.rodeo/x'))).toBe(false);
        expect(isLegacyHostRequest(new NextRequest('https://beta.gridsquirrel.app/x'))).toBe(false);
    });
});
