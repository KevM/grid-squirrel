import { fleetRedirect, readFleetResponse } from './tesla-fleet-response';
import { fleetRetryDelay } from './tesla-rate-limit';
export { TeslaApiError, TeslaAuthError, TeslaRegionError, isTeslaAuthError } from './tesla-fleet-response';
export { TeslaRateLimitError, RATE_LIMIT_FALLBACK_WAIT_MS } from './tesla-rate-limit';
import { IoDeadlineError, withIoDeadline, ioSignal, checkIoDeadline, abortable, ioDelay } from './io-deadline';
import {
    DEFAULT_FLEET_BASE_URL,
    normalizeFleetBaseUrl,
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

// Per-attempt Fleet API deadline. Without it a blackholed host can hold the
// login callback open until the route's maxDuration. Retries (401/421/429) each
// get their own attempt, so this bounds one request rather than the whole call.
const FLEET_REQUEST_TIMEOUT_MS = 8000;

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

        // Handle 401 (refresh once) and 429 (bounded backoff) in a single loop so
        // an expired/revoked token surfaced *after* a 429 retry still triggers the
        // refresh path instead of falling straight through to a hard error.
        let refreshAttempted = false;
        let rateLimitAttempt = 0;
        let regionRetried = false;
        while (true) {
            const response = await makeRequest();
            if (response.status === 401 && sentRefreshToken && this.config.tokenRefreshHandler && !refreshAttempted) {
                refreshAttempted = true;
                if (this.config.accessToken !== sentAccessToken) {
                    // A parallel request on this client already refreshed:
                    // retry with its credentials instead of rotating again.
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
                continue;
            }

            if (response.status === 429) {
                const delay = fleetRetryDelay(response.headers.get('Retry-After'), this.config.rateLimit, rateLimitAttempt);
                await ioDelay(delay);
                rateLimitAttempt++;
                continue;
            }

            if (response.status === 421) {
                const target = fleetRedirect(await abortable(response.text()), requestBaseUrl, regionRetried);
                regionRetried = true;
                await this.adoptBaseUrl(target);
                continue;
            }

            if (!response.ok && typeof path !== 'string'
                && (response.status === 401 || response.status === 403 || response.status === 404)) {
                this.config.onFinalSiteRejection?.(response.status);
            }
            return readFleetResponse<T>(response);
        }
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
