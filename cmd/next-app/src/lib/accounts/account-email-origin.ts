import { configuredOrigin } from '../app-origin';
import type { NextRequest } from 'next/server';

// A request host must never decide where a deployed app sends a bearer token.
export function accountEmailOrigin(request: NextRequest): string | null {
    const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
    const production = process.env.NODE_ENV === 'production';
    if (!configured) return production ? null : request.nextUrl.origin;
    return configuredOrigin(configured);
}
