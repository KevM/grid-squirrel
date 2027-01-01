import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';

const source = 'wasm/pwusage-core.wasm';
const compressed = source + '.br';
const raw = source + '.raw';
rmSync(raw, { force: true });
const fallback = 'public/wasm/pwusage-core.wasm';

if (existsSync(source)) {
    mkdirSync('public/wasm', { recursive: true });
    copyFileSync(source, fallback);
    const bytes = readFileSync(source);
    const bundle = brotliCompressSync(bytes, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    });
    // The optimized module is ~10.2 MB raw / 2.9 MB bundled. A full Foundation
    // import can silently restore 34 MB of ICU data. Local builds may omit wasm-opt.
    if (process.env.CI && (bytes.length > 12_000_000 || bundle.length > 3_500_000)) {
        throw new Error(`Core Wasm exceeds size budget (${bytes.length} raw, ${bundle.length} Brotli bytes)`);
    }
    if (process.env.PWUSAGE_WASM_RAW === '1') {
        rmSync(compressed, { force: true });
        copyFileSync(source, raw);
    } else {
        writeFileSync(compressed, bundle);
    }
} else {
    // Local builds without the Swift SDK must not reuse a previous build's bytes.
    rmSync(compressed, { force: true });
    rmSync(fallback, { force: true });
}
