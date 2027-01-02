import { createHash } from 'node:crypto';
import { brotliCompressSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { readFile, logEvent } = vi.hoisted(() => ({ readFile: vi.fn(), logEvent: vi.fn() }));
vi.mock('node:fs/promises', () => ({ readFile }));
vi.mock('./observability', () => ({ logEvent }));

// Minimal Wasm module exporting one page of memory for WASI.
const moduleBytes = Buffer.from('0061736d010000000503010001070a01066d656d6f72790200', 'hex');
const digest = createHash('sha256').update(moduleBytes).digest('hex');
const missing = Object.assign(new Error('missing'), { code: 'ENOENT' });

beforeEach(() => {
    vi.resetModules();
    readFile.mockReset().mockRejectedValue(missing);
    logEvent.mockClear();
    vi.stubEnv('PWUSAGE_WASM_BROTLI', 'on');
    vi.stubEnv('PWUSAGE_CORE_BUNDLE', 'br');
    vi.stubEnv('PWUSAGE_CORE_WASM_SHA256', digest);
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
    vi.stubEnv('PWUSAGE_CORE_WASM_SHA256', '0'.repeat(64));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(moduleBytes)));

    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).rejects.toThrow(/Wasm SHA-256 mismatch/);
});

it('shares a single verified Brotli initialization across concurrent requests', async () => {
    const compressed = brotliCompressSync(moduleBytes);
    readFile.mockRejectedValueOnce(missing).mockResolvedValueOnce(compressed);
    vi.stubGlobal('fetch', vi.fn());
    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    const [first, second] = await Promise.all([ensurePWUsageCoreWasm(), ensurePWUsageCoreWasm()]);
    expect(first).toBe(second);
    expect(readFile).toHaveBeenCalledTimes(2);
    expect(readFile).toHaveBeenLastCalledWith(expect.stringContaining('/wasm/pwusage-core.wasm.br'));
    expect(fetch).not.toHaveBeenCalled();
    expect(logEvent).toHaveBeenCalledWith('info', 'bill-pricing.wasm.initialized', expect.objectContaining({
        wasmLoaderId: expect.any(String), source: 'brotli', compressedBytes: compressed.length, decompressMs: expect.any(Number),
    }));
});

it.each([
    ['decompress', Buffer.from('invalid')],
    ['verify', brotliCompressSync(Buffer.from('different build'))],
] as const)('falls back to verified CDN bytes on bundle failure at %s', async (stage, compressed) => {
    readFile.mockRejectedValueOnce(missing).mockResolvedValueOnce(compressed);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(moduleBytes)));
    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).resolves.toHaveProperty('memory');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(logEvent).toHaveBeenCalledWith('warn', 'bill-pricing.wasm.bundle-fallback', { stage });
});

it('can bypass the compressed bundle during rollout', async () => {
    vi.stubEnv('PWUSAGE_WASM_BROTLI', 'off');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(moduleBytes)));
    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).resolves.toHaveProperty('memory');
    expect(readFile).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledTimes(1);
});

it.each([true, false])('loads the raw experiment with digest verification (valid=%s)', async valid => {
    vi.stubEnv('PWUSAGE_CORE_BUNDLE', 'raw');
    readFile.mockRejectedValueOnce(missing).mockResolvedValueOnce(valid ? moduleBytes : Buffer.from('wrong'));
    vi.stubGlobal('fetch', vi.fn(async () => new Response(moduleBytes)));
    const { ensurePWUsageCoreWasm } = await import('./pwusage-core-wasm');
    await expect(ensurePWUsageCoreWasm()).resolves.toHaveProperty('memory');
    expect(readFile).toHaveBeenLastCalledWith(expect.stringContaining('/wasm/pwusage-core.wasm.raw'));
    expect(fetch).toHaveBeenCalledTimes(valid ? 0 : 1);
    expect(logEvent).toHaveBeenCalledWith('info', 'bill-pricing.wasm.initialized', expect.objectContaining({
        source: valid ? 'raw' : 'fetch',
    }));
});
