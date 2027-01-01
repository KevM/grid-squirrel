import { writeFileSync } from 'node:fs';
import { callPWUsageCoreJson } from '../src/lib/pwusage-core-wasm';

// Swift's JSON encoder does not guarantee key order.
function sortKeys(_key: string, value: unknown) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')));
}

void callPWUsageCoreJson('smart_shift_job_metadata', {}).then(metadata => {
    writeFileSync('src/lib/job-metadata.generated.json', JSON.stringify(metadata, sortKeys, 2) + '\n');
});
