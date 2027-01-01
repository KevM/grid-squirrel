import rates from './rate-schedule-rules.generated.json';
import charging from './charge-window-rules.generated.json';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import jobs from './job-rules.generated.json';
import metadata from './job-metadata.generated.json';
import { callPWUsageCoreJson } from './pwusage-core-wasm';

it.each([jobs, charging, rates])('matches $source (regenerate with bash scripts/build-embedded-rules.sh)', artifact => {
    expect(createHash('sha256').update(readFileSync(artifact.source)).digest('hex')).toBe(artifact.sha256);
});

it.runIf(Boolean(process.env.CI) || existsSync('wasm/pwusage-core.wasm'))('matches the Core job catalog', async () => {
    expect(await callPWUsageCoreJson('smart_shift_job_metadata', {})).toEqual(metadata);
});

it('keeps the browser job rules self-contained and under 1 KiB', () => {
    const bytes = Buffer.from(jobs.wasm, 'base64');
    expect(bytes.length).toBeLessThan(1024);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(bytes))).toEqual([]);
});
