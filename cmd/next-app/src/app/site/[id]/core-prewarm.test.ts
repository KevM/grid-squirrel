import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const ensure = vi.hoisted(() => vi.fn());
vi.mock('@/lib/pwusage-core-wasm', () => ({ ensurePWUsageCoreWasm: ensure }));

beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.stubEnv('NEXT_PHASE', undefined);
    vi.stubEnv('PWUSAGE_WASM_BACKGROUND', undefined);
    vi.stubEnv('PWUSAGE_WASM_EARLY', '1');
});
afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
});

it.each(['disabled', 'build', 'background'])('skips speculative work when %s', async mode => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    if (mode === 'build') vi.stubEnv('NEXT_PHASE', 'phase-production-build');
    else if (mode === 'background') vi.stubEnv('PWUSAGE_WASM_BACKGROUND', '1');
    else vi.stubEnv('PWUSAGE_WASM_EARLY', undefined);
    (await import('./core-prewarm')).reportCorePrewarm();
    expect(ensure).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
});

it.each(['ready', 'failed'])('starts once without blocking and records %s at render', async outcome => {
    const log = vi.spyOn(console, 'info').mockImplementation(() => {});
    const gate = Promise.withResolvers<void>();
    ensure.mockReturnValue(gate.promise);
    const { reportCorePrewarm } = await import('./core-prewarm');
    expect(ensure).toHaveBeenCalledOnce();
    reportCorePrewarm();
    expect(log).toHaveBeenCalledWith('site.wasm.prewarm', expect.objectContaining({ prewarmStatus: 'pending' }));
    if (outcome === 'ready') gate.resolve();
    else gate.reject(new Error('unavailable'));
    await Promise.resolve();
    reportCorePrewarm();
    expect(log).toHaveBeenLastCalledWith('site.wasm.prewarm', expect.objectContaining({
        prewarmStatus: outcome, elapsedMs: expect.any(Number),
    }));
    expect(ensure).toHaveBeenCalledOnce();
});
