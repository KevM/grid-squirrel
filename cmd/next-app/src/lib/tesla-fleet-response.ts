import { abortable } from './io-deadline';
import { parseTesla421, type Tesla421Kind } from './tesla-region';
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

/** Only an allowlisted, different host may receive a retry, once per request. */
export function fleetRedirect(errorBody: string, requestBaseUrl: string, regionRetried: boolean): string {
    const parsed = parseTesla421(errorBody);
    const kind: Tesla421Kind = parsed.kind === 'out-of-region' && !parsed.baseUrl
        ? 'unknown'
        : parsed.kind;

    if (kind === 'out-of-region' && !regionRetried
        && parsed.baseUrl && parsed.baseUrl !== requestBaseUrl) {
        return parsed.baseUrl;
    }

    if (kind === 'partner-not-registered') {
        console.error(
            `[TeslaClient] Tesla partner app is not registered for ${requestBaseUrl}. Register the app for this region.`
        );
    } else if (kind === 'out-of-region') {
        console.warn(
            `[TeslaClient] Tesla 421 did not resolve to a different host than ${requestBaseUrl}`
        );
    } else {
        console.warn('[TeslaClient] Tesla 421 named no supported regional host');
    }
    throw new TeslaRegionError(kind, requestBaseUrl);
}

export async function readFleetResponse<T>(response: Response): Promise<T> {
    if (response.ok) return abortable(response.json());
    const body = await abortable(response.text());
    const shortBody = body.length > 200 ? body.substring(0, 200) + '...' : body;
    const message = `Tesla API Error: ${response.status} ${shortBody}`;
    if (response.status === 401 || response.status === 403) {
        throw new TeslaAuthError(message, response.status);
    }
    throw new TeslaApiError(message, response.status);
}
