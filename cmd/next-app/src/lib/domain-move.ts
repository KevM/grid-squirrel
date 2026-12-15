import type { NextRequest } from 'next/server';

/**
 * Parses an app origin from configuration. Same rules as accountEmailOrigin: no
 * credentials, https only in production (http is allowed elsewhere for local dev).
 */
function parseOrigin(raw: string | undefined): string | null {
    const configured = raw?.trim();
    if (!configured) return null;
    const production = process.env.NODE_ENV === 'production';
    try {
        const url = new URL(configured);
        if (url.username || url.password) return null;
        if (url.protocol === 'https:' || (!production && url.protocol === 'http:')) return url.origin;
    } catch {
        // Treat invalid configuration like a missing origin.
    }
    return null;
}

/** The origin this deployment serves from, as configured. Never derived from a request. */
export function canonicalAppOrigin(): string | null {
    return parseOrigin(process.env.NEXT_PUBLIC_APP_URL);
}

/**
 * The origin of the host being moved away from. Null means no move: unset, invalid,
 * or the same as the canonical origin (which would otherwise redirect to itself).
 */
export function legacyAppOrigin(): string | null {
    const canonical = canonicalAppOrigin();
    if (!canonical) return null;
    const legacy = parseOrigin(process.env.LEGACY_APP_URL);
    return legacy && legacy !== canonical ? legacy : null;
}

export function domainMoveActive(): boolean {
    return legacyAppOrigin() !== null;
}

/** True for requests arriving on the legacy host while the domain move is active. */
export function isLegacyHostRequest(request: NextRequest): boolean {
    const legacy = legacyAppOrigin();
    return legacy !== null && request.nextUrl.host === new URL(legacy).host;
}
