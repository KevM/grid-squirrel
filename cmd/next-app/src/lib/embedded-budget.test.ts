import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

const files = readdirSync('src/lib').filter(file => file.endsWith('-rules.generated.json'));

it.each(files)('%s matches Core and stays small enough for synchronous startup', file => {
    const artifact = JSON.parse(readFileSync(`src/lib/${file}`, 'utf8'));
    expect(createHash('sha256').update(readFileSync(artifact.source)).digest('hex')).toBe(artifact.sha256);
    const bytes = Buffer.from(artifact.wasm, 'base64');
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(bytes))).toEqual([]);
});
