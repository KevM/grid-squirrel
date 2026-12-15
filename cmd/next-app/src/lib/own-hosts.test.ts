import { afterEach, describe, expect, it, vi } from 'vitest';
import { isOwnHostname, ownHostnames } from './own-hosts';

describe('own hosts', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('includes both production domains whichever one is configured', () => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://gridsquirrel.app');
        expect(isOwnHostname('pwusage.fm.rodeo')).toBe(true);
        expect(isOwnHostname('GRIDSQUIRREL.APP')).toBe(true);
        expect(isOwnHostname('www.gridsquirrel.app')).toBe(true);
        expect(isOwnHostname('claude.ai')).toBe(false);
    });

    it('adds the configured base URL host (previews, local)', () => {
        vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://pwusagebeta.fm.rodeo');
        expect(ownHostnames().has('pwusagebeta.fm.rodeo')).toBe(true);
        expect(ownHostnames().has('pwusage.fm.rodeo')).toBe(true);
    });
});
