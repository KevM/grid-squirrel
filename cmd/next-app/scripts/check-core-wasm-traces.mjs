import { deepStrictEqual, ok } from 'node:assert/strict';
import { existsSync, globSync, readFileSync } from 'node:fs';
import routes from './core-wasm-routes.json' with { type: 'json' };

// A broad trace glob can silently add the Core bundle to every site function.
if (existsSync('wasm/pwusage-core.wasm')) {
    const root = '.next/server/app';
    const suffix = '.js.nft.json';
    const bundled = [];
    const extension = process.env.PWUSAGE_WASM_RAW === '1' ? 'raw' : 'br';
    for (const trace of globSync('**/*' + suffix, { cwd: root })) {
        const { files } = JSON.parse(readFileSync(root + '/' + trace, 'utf8'));
        ok(!files.some(file => file.endsWith('/pwusage-core.wasm')), 'Raw Wasm traced in ' + trace);
        const artifacts = files.filter(file => /\/pwusage-core\.wasm\.(raw|br)$/.test(file));
        if (artifacts.length) {
            ok(artifacts.length === 1 && artifacts[0].endsWith('.' + extension), 'Wrong Core bundle in ' + trace);
            bundled.push('/' + trace.slice(0, -suffix.length));
        }
    }
    deepStrictEqual(bundled.sort(), routes.toSorted(), 'Unexpected Core Wasm route bundles');
}
