import { getAppBaseUrl } from './url-utils';

/**
 * Every production hostname that serves (or redirects to) this app. Both domains stay live
 * through the move to gridsquirrel.app, and the old one keeps redirecting after it, so
 * self-origin guards must refuse all of them, not only the one NEXT_PUBLIC_APP_URL names.
 */
export const PRODUCTION_HOSTNAMES: readonly string[] = ['pwusage.fm.rodeo', 'gridsquirrel.app', 'www.gridsquirrel.app'];

/** Production hostnames plus the configured base URL's (a preview or local origin). */
export function ownHostnames(): Set<string> {
    const hosts = new Set(PRODUCTION_HOSTNAMES);
    try {
        hosts.add(new URL(getAppBaseUrl()).hostname);
    } catch {
        // A malformed base URL adds nothing; the production hosts still apply.
    }
    return hosts;
}

/** True for a hostname this app serves. URL already lowercases hostnames; this does too. */
export function isOwnHostname(hostname: string): boolean {
    return ownHostnames().has(hostname.toLowerCase());
}
