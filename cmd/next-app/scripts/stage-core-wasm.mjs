import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { brotliCompressSync, constants } from 'node:zlib';

const source = 'wasm/pwusage-core.wasm';
const compressed = source + '.br';
const fallback = 'public/wasm/pwusage-core.wasm';

if (existsSync(source)) {
    mkdirSync('public/wasm', { recursive: true });
    copyFileSync(source, fallback);
    writeFileSync(compressed, brotliCompressSync(readFileSync(source), {
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
    }));
} else {
    // Local builds without the Swift SDK must not reuse a previous build's bytes.
    rmSync(compressed, { force: true });
    rmSync(fallback, { force: true });
}
