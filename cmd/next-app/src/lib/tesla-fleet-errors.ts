import type { Tesla421Kind } from './tesla-region';
import { TeslaRefreshError } from './tesla-refresh-outcome';

export class TeslaAuthError extends Error {
    readonly status: number;

    constructor(message: string, status: number = 401) {
        super(message);
        this.name = 'TeslaAuthError';
        this.status = status;
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, TeslaAuthError);
        }
    }
}

/**
 * Any other non-OK Tesla answer (404, 412, 5xx...). `status` lets logs record the HTTP code via
 * errorFields without the message, which can echo Tesla's response body. Not an auth error.
 */
export class TeslaApiError extends Error {
    readonly status: number;

    constructor(message: string, status: number) {
        super(message);
        this.name = 'TeslaApiError';
        this.status = status;
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, TeslaApiError);
        }
    }
}

function regionErrorMessage(kind: Tesla421Kind, host: string): string {
    if (kind === 'partner-not-registered') {
        return `Tesla API Error: 421 Tesla partner account is not registered in ${host}`;
    }
    if (kind === 'out-of-region') {
        return `Tesla API Error: 421 region response did not resolve to a different host than ${host}`;
    }
    return 'Tesla API Error: 421 response did not identify a supported regional host';
}

/**
 * A 421 that must not be followed as a host redirect: the partner app is not
 * registered in the region, the body named no allowlisted host, or following
 * the redirect did not fix the response. The raw Tesla body is never included
 * in the message to avoid logging provider data.
 */
export class TeslaRegionError extends Error {
    readonly kind: Tesla421Kind;
    readonly host: string;

    constructor(kind: Tesla421Kind, host: string) {
        super(regionErrorMessage(kind, host));
        this.name = 'TeslaRegionError';
        this.kind = kind;
        this.host = host;
        if (Error.captureStackTrace) {
            Error.captureStackTrace(this, TeslaRegionError);
        }
    }
}
export function isTeslaAuthError(error: unknown): boolean {
    if (error instanceof TeslaAuthError || (error instanceof Error && error.name === 'TeslaAuthError')) {
        return true;
    }
    return error instanceof TeslaRefreshError && error.outcome === 'credential_rejected';
}

/** Tesla answered 429. `retryAt` is when Tesla allows the next request. */
export class TeslaRateLimitError extends Error {
    readonly retryAt: Date;
    readonly retryAfterSource: 'header' | 'fallback';

    constructor(retryAt: Date, retryAfterSource: 'header' | 'fallback') {
        super(`Tesla API Error: 429 rate limited until ${retryAt.toISOString()}`);
        this.name = 'TeslaRateLimitError';
        this.retryAt = retryAt;
        this.retryAfterSource = retryAfterSource;
    }
}
