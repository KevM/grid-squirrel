import { TeslaRefreshError } from './tesla-refresh-outcome';
import { IoDeadlineError, withIoDeadline, ioSignal, checkIoDeadline, abortable, ioDelay } from './io-deadline';
import {
    DEFAULT_FLEET_BASE_URL,
    normalizeFleetBaseUrl,
    parseTesla421,
    type Tesla421Kind,
} from './tesla-region';

export interface StoredTeslaCredentials {
    access_token?: string | null;
    refresh_token?: string | null;
    /** Tesla's current energy_site_id for the pinned account, not Site.id. */
    tesla_energy_site_id?: string | null;
}

export interface TeslaClientConfig {
    /** Absolute deadline shared by all Fleet requests in a time-limited lookup. */
    deadlineMs?: number;
    accessToken: string;
    /**
     * Runs before each Fleet request. It may return the account's stored
     * credentials; a rotated pair is adopted so a stale copy never reaches Tesla.
     */
    beforeRequest?: () => Promise<StoredTeslaCredentials | null | void>;
    /** Site clients require a membership mapping on every site request. */
    requireTeslaSiteMapping?: boolean;
    /** Final site rejection after refresh and retries; never initiates reconciliation. */
    onFinalSiteRejection?: (status: 401 | 403 | 404) => void;
    refreshToken?: string;
    onTokenUpdate?: (accessToken: string, refreshToken: string) => void;
    onTokenError?: (error: Error) => void;
    tokenRefreshHandler?: (refreshToken: string) => Promise<{ access_token: string; refresh_token: string }>;
    /** The account's regional Fleet host; unknown or unrecognized hosts use North America. */
    baseUrl?: string | null;
    /** Called when Tesla points this account at another regional host (users/region or a 421). */
    onBaseUrlChange?: (baseUrl: string) => void | Promise<void>;
    /**
     * `retry` (default) sleeps a capped `Retry-After` and retries a 429 in process.
     * `surface` throws `TeslaRateLimitError` on the first 429 so the caller can
     * stop and hand Tesla's actual wait to a client that schedules the retry.
     */
    rateLimit?: 'retry' | 'surface';
}

const RATE_LIMIT_MAX_RETRIES = 2;
// Per-attempt Fleet API deadline. Without it a blackholed host can hold the
// login callback open until the route's maxDuration. Retries (401/421/429) each
// get their own attempt, so this bounds one request rather than the whole call.
const FLEET_REQUEST_TIMEOUT_MS = 8000;
const RATE_LIMIT_DEFAULT_DELAY_MS = 1000;
const RATE_LIMIT_MAX_DELAY_MS = 60_000;

const sleep = ioDelay;

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into a delay
 * in milliseconds, falling back to a default and capping absurd values.
 */
function parseRetryAfter(header: string | null): number {
    if (!header) return RATE_LIMIT_DEFAULT_DELAY_MS;

    const seconds = Number(header);
    if (Number.isFinite(seconds)) {
        return Math.min(Math.max(seconds, 0) * 1000, RATE_LIMIT_MAX_DELAY_MS);
    }

    const dateMs = Date.parse(header);
    if (!Number.isNaN(dateMs)) {
        return Math.min(Math.max(dateMs - Date.now(), 0), RATE_LIMIT_MAX_DELAY_MS);
    }

    return RATE_LIMIT_DEFAULT_DELAY_MS;
}

/** Wait assumed when Tesla's 429 names no usable `Retry-After`. */
export const RATE_LIMIT_FALLBACK_WAIT_MS = 60_000;
/** Longest surfaced wait: a misread header must not park a client for weeks. */
const RATE_LIMIT_MAX_WAIT_MS = 24 * 60 * 60_000;
// IMF-fixdate, the HTTP-date form senders must use. Date.parse alone also accepts "-5" or "1.5".
const HTTP_DATE_PATTERN = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Tesla's retry deadline from a 429, uncapped by the in-process retry limit.
 * `source` says whether Tesla supplied it or the documented fallback was used.
 */
function parseRetryDeadline(header: string | null, now: number): { retryAt: Date; source: 'header' | 'fallback' } {
    const value = header?.trim() ?? '';
    let waitMs: number | null = null;
    if (/^\d+$/.test(value)) waitMs = Number(value) * 1000;
    else if (HTTP_DATE_PATTERN.test(value)) {
        const dateMs = Date.parse(value);
        if (!Number.isNaN(dateMs)) waitMs = Math.max(dateMs - now, 0);
    }
    if (waitMs === null) return { retryAt: new Date(now + RATE_LIMIT_FALLBACK_WAIT_MS), source: 'fallback' };
    return { retryAt: new Date(now + Math.min(waitMs, RATE_LIMIT_MAX_WAIT_MS)), source: 'header' };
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
 * in the message because isTeslaAuthError matches message substrings.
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

// One transport per account client. Requests share rotating credentials and the
// regional host, but each retry loop owns its own sent credentials and budgets.
export class TeslaFleetTransport {
    private baseUrl: string;
    private config: TeslaClientConfig;
    private retiredRefreshTokens = new Set<string>();

    constructor(config: TeslaClientConfig | string) {
        if (typeof config === 'string') {
            this.config = { accessToken: config };
        } else {
            this.config = config;
        }
        this.baseUrl = normalizeFleetBaseUrl(this.config.baseUrl) ?? DEFAULT_FLEET_BASE_URL;
    }

    getBaseUrl(): string {
        return this.baseUrl;
    }

    /** Switch to an allowlisted regional host and tell the owner so it can be stored. */
    private async adoptBaseUrl(baseUrl: string): Promise<void> {
        if (baseUrl === this.baseUrl) return;
        console.log(`[TeslaClient] Switching Fleet API host ${this.baseUrl} -> ${baseUrl}`);
        this.baseUrl = baseUrl;
        try {
            await this.config.onBaseUrlChange?.(baseUrl);
        } catch (err) {
            // Persisting is best effort: a later 421 re-learns the host.
            console.error('[TeslaClient] Failed to record Fleet API host:', err);
        }
    }

    /**
     * Take another worker's rotation instead of refreshing a consumed grant.
     * A grant this client already replaced is never adopted back, and a client
     * without a coordinated refresh handler takes only the access token: it
     * would otherwise exchange the account's grant outside the lease and lose
     * the replacement.
     */
    private adoptStoredCredentials(stored: StoredTeslaCredentials | null | void): void {
        if (!stored?.access_token || !stored.refresh_token) return;
        if (!this.config.tokenRefreshHandler) {
            this.config.accessToken = stored.access_token;
            return;
        }
        if (stored.refresh_token === this.config.refreshToken || this.retiredRefreshTokens.has(stored.refresh_token)) return;
        if (this.config.refreshToken) this.retiredRefreshTokens.add(this.config.refreshToken);
        this.config.accessToken = stored.access_token;
        this.config.refreshToken = stored.refresh_token;
    }

    private sitePath(siteId: string, suffix: string): (stored: StoredTeslaCredentials | null | void) => string {
        return (stored) => {
            const teslaId = this.config.requireTeslaSiteMapping ? stored?.tesla_energy_site_id : siteId;
            if (!teslaId) throw new Error(`Tesla site mapping missing for ${siteId}`);
            return `/api/1/energy_sites/${encodeURIComponent(teslaId)}/${suffix}`;
        };
    }

    fetchSite<T>(siteId: string, suffix: string, options?: RequestInit): Promise<T> {
        return this.fetch<T>(this.sitePath(siteId, suffix), options);
    }

    async fetch<T>(path: string | ((stored: StoredTeslaCredentials | null | void) => string), options?: RequestInit): Promise<T> {
        if (this.config.deadlineMs === undefined) return this.request<T>(path, options);
        const remaining = this.config.deadlineMs - Date.now();
        if (remaining <= 0) throw new IoDeadlineError();
        return withIoDeadline(remaining, () => this.request<T>(path, options));
    }

    private async request<T>(path: string | ((stored: StoredTeslaCredentials | null | void) => string), options?: RequestInit): Promise<T> {
        // The host this request last went to. Concurrent requests share this.baseUrl,
        // so a 421 is judged against the host that answered it, not the current one.
        let requestBaseUrl = this.baseUrl;
        // The credentials this request was sent with. Parallel requests share
        // this.config, so a 401 is judged against what it actually sent.
        let sentAccessToken = this.config.accessToken;
        let sentRefreshToken = this.config.refreshToken;
        const makeRequest = async () => {
            const stored = this.config.beforeRequest ? await this.config.beforeRequest() : undefined;
            if (this.config.beforeRequest) this.adoptStoredCredentials(stored);
            const token = this.config.accessToken;
            sentAccessToken = token;
            sentRefreshToken = this.config.refreshToken;
            requestBaseUrl = this.baseUrl;
            const url = `${requestBaseUrl}${typeof path === 'string' ? path : path(stored)}`;
            const headers = {
                "Authorization": `Bearer ${token}`,
                "Content-Type": "application/json",
                ...options?.headers,
            };
            checkIoDeadline();
            const signals: AbortSignal[] = [AbortSignal.timeout(FLEET_REQUEST_TIMEOUT_MS)];
            const inherited = ioSignal();
            if (inherited) signals.push(inherited);
            if (options?.signal) signals.push(options.signal);
            const signal = signals.length === 1 ? signals[0] : AbortSignal.any(signals);
            return abortable(fetch(url, { ...options, headers, signal }), signal);
        };

        let response = await makeRequest();

        // Handle 401 (refresh once) and 429 (bounded backoff) in a single loop so
        // an expired/revoked token surfaced *after* a 429 retry still triggers the
        // refresh path instead of falling straight through to a hard error.
        let refreshAttempted = false;
        let rateLimitAttempt = 0;
        let regionRetried = false;
        let regionError: TeslaRegionError | undefined;
        let errorBody: string | undefined;
        while (true) {
            if (response.status === 401 && sentRefreshToken && this.config.tokenRefreshHandler && !refreshAttempted) {
                refreshAttempted = true;
                if (this.config.accessToken !== sentAccessToken) {
                    // A parallel request on this client already refreshed:
                    // retry with its credentials instead of rotating again.
                    response = await makeRequest();
                    continue;
                }
                console.log('Tesla API 401, attempting refresh...');
                try {
                    const newTokens = await abortable(this.config.tokenRefreshHandler(sentRefreshToken));
                    if (sentRefreshToken !== newTokens.refresh_token) this.retiredRefreshTokens.add(sentRefreshToken);
                    this.config.accessToken = newTokens.access_token;
                    this.config.refreshToken = newTokens.refresh_token;

                    if (this.config.onTokenUpdate) {
                        this.config.onTokenUpdate(newTokens.access_token, newTokens.refresh_token);
                    }
                } catch (refreshError) {
                    checkIoDeadline();
                    console.error('Token refresh failed:', refreshError);
                    if (this.config.onTokenError && refreshError instanceof Error) {
                        await this.config.onTokenError(refreshError);
                    }
                    // Preserve the refresh failure. The original 401 only says
                    // the access token expired; a transient token-endpoint error
                    // must not be reclassified as revoked credentials.
                    throw refreshError;
                }
                // A retry can reach Tesla and then lose its response. Keep that
                // transport failure distinct from the original rejected request.
                response = await makeRequest();
                continue;
            }

            // Honor Tesla's rate limiting: back off on 429 and retry a bounded
            // number of times before surfacing the error.
            if (response.status === 429 && this.config.rateLimit !== 'surface' && rateLimitAttempt < RATE_LIMIT_MAX_RETRIES) {
                const delayMs = parseRetryAfter(response.headers.get('Retry-After'));
                console.warn(`Tesla API 429, retrying in ${delayMs}ms (attempt ${rateLimitAttempt + 1}/${RATE_LIMIT_MAX_RETRIES})`);
                await sleep(delayMs);
                rateLimitAttempt++;
                response = await makeRequest();
                continue;
            }

            // Wrong region: Tesla names the account's host in the body. Follow an
            // out-of-region redirect once, and only to an allowlisted Fleet host.
            // A 421 can also mean the partner app is not registered in the region
            // that answered; that host is usually the current one, so retrying is
            // a no-op and must surface as a region error instead.
            if (response.status === 421) {
                errorBody = await abortable(response.text());
                const parsed = parseTesla421(errorBody);
                const kind: Tesla421Kind = parsed.kind === 'out-of-region' && !parsed.baseUrl
                    ? 'unknown'
                    : parsed.kind;

                if (kind === 'out-of-region' && !regionRetried
                    && parsed.baseUrl && parsed.baseUrl !== requestBaseUrl) {
                    regionRetried = true;
                    await this.adoptBaseUrl(parsed.baseUrl);
                    errorBody = undefined;
                    response = await makeRequest();
                    continue;
                }

                regionError = new TeslaRegionError(kind, requestBaseUrl);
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
            }

            break;
        }

        if (regionError) {
            throw regionError;
        }

        if (response.status === 429) {
            const { retryAt, source } = parseRetryDeadline(response.headers.get('Retry-After'), Date.now());
            throw new TeslaRateLimitError(retryAt, source);
        }

        if (!response.ok) {
            if (typeof path !== 'string' && (response.status === 401 || response.status === 403 || response.status === 404)) {
                this.config.onFinalSiteRejection?.(response.status);
            }
            const body = errorBody ?? await abortable(response.text());
            const shortBody = body.length > 200 ? body.substring(0, 200) + '...' : body;
            if (response.status === 401 || response.status === 403) {
                throw new TeslaAuthError(`Tesla API Error: ${response.status} ${shortBody}`, response.status);
            }
            throw new TeslaApiError(`Tesla API Error: ${response.status} ${shortBody}`, response.status);
        }

        return abortable(response.json());
    }

    /**
     * Ask Tesla which regional host serves this account (GET /api/1/users/region,
     * answered by any region) and use it for later calls. Returns the host in use.
     */
    async resolveRegion(): Promise<string> {
        const result = await this.fetch<{ response?: { region?: string; fleet_api_base_url?: string } }>("/api/1/users/region");
        const baseUrl = normalizeFleetBaseUrl(result.response?.fleet_api_base_url);
        if (baseUrl) {
            await this.adoptBaseUrl(baseUrl);
        } else {
            console.warn('[TeslaClient] users/region returned no recognized Fleet host:', JSON.stringify(result).substring(0, 200));
        }
        return this.baseUrl;
    }
}
