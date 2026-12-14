import { readFileSync } from 'node:fs';
import path from 'node:path';
import type { TeslaAppId } from './tesla-apps';

// Tesla reads each app's public key from the app's own domain, so the key served
// depends on the request host.
const APP_BY_HOST: Record<string, TeslaAppId> = {
    'pwusage.fm.rodeo': 'tesla:pwusage',
    'gridsquirrel.app': 'tesla:gridsquirrel',
};

/** The Tesla app whose domain is `host` (case and port ignored), if any. */
export function teslaAppForHost(host: string | null): TeslaAppId | undefined {
    if (!host) return undefined;
    const name = host.trim().toLowerCase().replace(/:\d+$/, '');
    return Object.hasOwn(APP_BY_HOST, name) ? APP_BY_HOST[name] : undefined;
}

// Read from disk (not imported) so a missing key is just "no key yet". next.config.ts
// traces these files into the standalone build via outputFileTracingIncludes.
const KEY_DIR = path.join(process.cwd(), 'src', 'lib', 'tesla-public-keys');
const PEM_FILES: Record<TeslaAppId, string> = {
    'tesla:pwusage': 'pwusage.pem',
    'tesla:gridsquirrel': 'gridsquirrel.pem',
};

/** The committed public key for `app`, or undefined when none has been committed yet. */
export function teslaPublicKeyPem(app: TeslaAppId): string | undefined {
    try {
        return readFileSync(path.join(KEY_DIR, PEM_FILES[app]), 'utf8');
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw error;
    }
}
