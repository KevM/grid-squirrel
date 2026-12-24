import { afterEach, beforeEach, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', () => ({
    readFile: async () => { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); },
}));

beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('VERCEL_URL', 'deployment.example');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.example');
    vi.stubEnv('VERCEL_DEPLOYMENT_ID', 'test');
    vi.stubEnv('VERCEL_AUTOMATION_BYPASS_SECRET', 'test-bypass');
});

afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
});

it('reports invalid responses when neither origin serves Wasm', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('<!DOCTYPE html>')));
    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).rejects.toThrow(/deployment\.example.*invalid Wasm.*app\.example.*invalid Wasm/);
});

it.each([200, 302])('falls back after HTTP %i from login and initializes the public module', async (status) => {
    // Minimal Wasm module exporting one page of memory for WASI.
    const moduleBytes = Buffer.from('0061736d010000000503010001070a01066d656d6f72790200', 'hex');
    const fetchMock = vi.fn()
        .mockResolvedValueOnce(new Response('<!DOCTYPE html>', { status }))
        .mockResolvedValueOnce(new Response(moduleBytes));
    vi.stubGlobal('fetch', fetchMock);

    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).resolves.toHaveProperty('memory');
    expect(fetchMock.mock.calls).toEqual([
        ['https://deployment.example/wasm/pwusage-core.wasm?v=test', {
            headers: { 'x-vercel-protection-bypass': 'test-bypass' }, redirect: 'manual',
        }],
        ['https://app.example/wasm/pwusage-core.wasm?v=test', { headers: {}, redirect: 'manual' }],
    ]);
});

it('rejects a fallback Wasm binary whose SHA-256 does not match the build digest', async () => {
    const moduleBytes = Buffer.from('0061736d010000000503010001070a01066d656d6f72790200', 'hex');
    vi.stubEnv('PWUSAGE_CORE_WASM_SHA256', '0'.repeat(64));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(moduleBytes)));

    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).rejects.toThrow(/Wasm SHA-256 mismatch/);
});
