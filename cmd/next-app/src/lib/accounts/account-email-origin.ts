import type { NextRequest } from 'next/server';

// A request host must never decide where a deployed app sends a bearer token.
export function accountEmailOrigin(request: NextRequest): string | null {
    const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
    const production = process.env.NODE_ENV === 'production';
    if (!configured) return production ? null : request.nextUrl.origin;

    try {
        const url = new URL(configured);
        if (url.username || url.password) return null;
        if (url.protocol === 'https:' || (!production && url.protocol === 'http:')) return url.origin;
    } catch {
        // Treat invalid configuration like a missing origin.
    }
    return null;
}
