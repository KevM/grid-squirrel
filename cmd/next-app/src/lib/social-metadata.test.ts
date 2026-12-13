import { afterEach, describe, expect, it, vi } from 'vitest';

async function load(env: string) {
    vi.resetModules();
    vi.stubEnv('VERCEL_ENV', env);
    return import('./social-metadata');
}

describe('social metadata branding', () => {
    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('names the site Grid Squirrel', async () => {
        expect((await load('production')).SITE_NAME).toBe('Grid Squirrel');
    });

    it('titles production Grid Squirrel', async () => {
        expect((await load('production')).APP_TITLE).toBe('Grid Squirrel');
    });

    it('marks preview deployments', async () => {
        expect((await load('preview')).APP_TITLE).toBe('Grid Squirrel (Preview)');
    });
});
