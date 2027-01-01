import { PHASE_PRODUCTION_BUILD } from 'next/constants';
import { logEvent } from '@/lib/observability';
import { ensurePWUsageCoreWasm } from '@/lib/pwusage-core-wasm';

// Only the site page imports this module. Loading it can precede request handling,
// but Next can also evaluate it lazily on the first visit to any tab.
const enabled = process.env.PWUSAGE_WASM_EARLY === '1'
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
