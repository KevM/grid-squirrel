import { after } from 'next/server';
import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { logEvent } from '@/lib/observability';
import { ensurePWUsageCoreWasm, isPWUsageCoreWasmStarted } from '@/lib/pwusage-core-wasm';

// Only the site page imports this module. Loading it can precede request handling,
// but Next can also evaluate it lazily on the first visit to any tab.
const enabled = process.env.PWUSAGE_WASM_BACKGROUND !== '1'
    && process.env.PWUSAGE_WASM_EARLY === '1'
    && process.env.NEXT_PHASE !== PHASE_PRODUCTION_BUILD;
const started = performance.now();
let state: 'pending' | 'ready' | 'failed' = 'pending';
let elapsedMs: number | undefined;

if (enabled) {
    // Never block module evaluation. The loader clears a rejected promise so the
    // existing tab-specific warmup can retry a failed speculative start.
    void ensurePWUsageCoreWasm().then(
        () => { state = 'ready'; elapsedMs = performance.now() - started; },
        () => { state = 'failed'; elapsedMs = performance.now() - started; },
    );
}

export function reportCorePrewarm() {
    if (!enabled) return;
    // Module-level initialization may lack an Axiom request scope. Capture its
    // status inside the page scope without attributing startup to every render.
    logEvent('info', 'site.wasm.prewarm', {
        prewarmStatus: state, elapsedMs, ageMs: performance.now() - started,
    });
}

/** Called only after sign-in and site read access succeed. */
export function warmCoreInBackground() {
    if (isPWUsageCoreWasmStarted()) return;

    // Pass the in-flight work to after(), not a callback that starts it on close.
    // The loader owns deduplication and resets its cache on rejection.
    const warmup = ensurePWUsageCoreWasm().then(
        () => undefined,
        () => { logEvent('warn', 'site.wasm.background-failed'); },
    );
    try {
        after(warmup);
    } catch {
        // Keep the ordinary request-time load if background work is unavailable.
        logEvent('warn', 'site.wasm.background-unavailable');
    }
}
