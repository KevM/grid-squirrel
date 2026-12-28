export const PROXY_VERSION = "1.0.0";

export interface Env {
  /** KV namespace storing OAuth tokens, system_id, cached telemetry, and quota counters. */
  ENPHASE_KV: KVNamespace;

  /** Enphase Developer Portal API v4 credentials (set via `wrangler secret put`). */
  ENPHASE_API_KEY: string;
  ENPHASE_CLIENT_ID: string;
  ENPHASE_CLIENT_SECRET: string;
  ENPHASE_REDIRECT_URI: string;

  /** Required bearer token protecting all data endpoints (set via `wrangler secret put`). */
  PROXY_AUTH_TOKEN: string;

  /** Optional comma-separated list of allowed browser origins for strict CORS. */
  ALLOWED_ORIGINS?: string;

  /** Optional explicit Enphase system_id override (skips auto-discovery on callback). */
  ENPHASE_SYSTEM_ID?: string;

  /** Minimum KV cache TTL in seconds (default: 1800 / 30 min). */
  CACHE_TTL_SECONDS?: string;

  /** Monthly upstream API call cap (default: 900; set to "0" to disable local cap and rely on reactive 429 backoff). */
  MONTHLY_HIT_CAP?: string;

  /** Fallback cooldown in seconds after an upstream 429 without Retry-After (default: 3600). */
  RATE_LIMIT_COOLDOWN_SECONDS?: string;

  /** Max ?force=true refreshes allowed per UTC hour (default: 4). */
  FORCE_REFRESH_LIMIT_PER_HOUR?: string;
}

export interface StoredOAuthTokens {
  access_token: string;
  refresh_token: string;
  /** Unix epoch milliseconds when access_token expires. */
  expires_at: number;
  updated_at: string;
}

export interface NormalizedTelemetry {
  /** ISO-8601 UTC timestamp of the reading (from Enphase last_report_at or fetch time). */
  timestamp: string;
  /** Whether this response was served from KV cache rather than a fresh upstream fetch. */
  cached: boolean;
  /** Age of the cached reading in whole seconds (0 for a fresh upstream fetch). */
  cacheAgeSeconds: number;
  /** Current solar production power in watts, or null if unavailable from Enphase. */
  productionWatts: number | null;
  /** Current site consumption power in watts, or null if unavailable or no consumption CT is present. */
  consumptionWatts: number | null;
  /** Cumulative solar energy produced today in watt-hours, or null if unavailable. */
  energyTodayWh: number | null;
  /** Cumulative lifetime solar energy produced in watt-hours, or null if unavailable. */
  lifetimeWh: number | null;
  /** Present and true when serving stale cache due to monthly quota cap or upstream failure. */
  stale?: boolean;
  /** Human-readable warning when stale data is returned. */
  warning?: string;
}

export interface CachedTelemetryRecord {
  fetchedAtMs: number;
  telemetry: Omit<NormalizedTelemetry, "cached" | "cacheAgeSeconds" | "stale" | "warning">;
}

export interface UpstreamCooldownRecord {
  untilMs: number;
  retryAfterSeconds: number;
  recordedAt: string;
  observedHeaders: Record<string, string>;
}

export interface LastUpstreamRecord {
  at: string;
  path: string;
  status: number;
  ok: boolean;
  rateLimitHeaders: Record<string, string>;
  errorSummary?: string;
}

export interface LastRefreshErrorRecord {
  at: string;
  message: string;
}

export interface SystemSummaryInfo {
  systemId: string;
  name?: string;
  status?: string;
}

export interface StoredSystemInfo {
  systemId: string;
  name?: string;
  availableSystems?: SystemSummaryInfo[];
}

export interface DiagnosticsResponse {
  version: string;
  configCheck: {
    hasApiKey: boolean;
    hasClientId: boolean;
    hasClientSecret: boolean;
    hasRedirectUri: boolean;
    hasProxyAuthToken: boolean;
    corsMode: "deny_all_browser_origins" | "allowlist";
  };
  oauth: {
    authorized: boolean;
    tokenExpiresAt: string | null;
    needsRefresh: boolean;
    lastRefreshedAt: string | null;
    lastRefreshError: LastRefreshErrorRecord | null;
  };
  system: {
    systemIdConfigured: boolean;
    systemName: string | null;
    availableSystemsCount: number | null;
    hasConsumptionCt: boolean;
  };
  quota: {
    monthBucket: string;
    hitsUsedMonth: number;
    monthlyHitCap: number | "unlimited";
    forceRefreshesUsedThisHour: number;
    forceRefreshLimitPerHour: number;
    activeCooldownUntil: string | null;
  };
  cache: {
    hasCachedTelemetry: boolean;
    cacheAgeSeconds: number | null;
    cacheTtlSeconds: number;
  };
  lastUpstream: LastUpstreamRecord | null;
}

export interface EnphaseSystemSummaryResponse {
  system_id?: number;
  current_power?: number | null;
  energy_today?: number | null;
  energy_lifetime?: number | null;
  last_report_at?: number | null;
  status?: string;
}

export interface EnphaseTelemetryInterval {
  end_at?: number;
  devices_reporting?: number;
  powr?: number;
  enwh?: number;
}

export interface EnphaseProductionMicroResponse {
  system_id?: number;
  total_devices?: number;
  intervals?: EnphaseTelemetryInterval[];
}

export interface EnphaseConsumptionMeterResponse {
  system_id?: number;
  intervals?: EnphaseTelemetryInterval[];
}

export interface EnphaseSystemsListResponse {
  systems?: Array<{
    system_id: number;
    name?: string;
    status?: string;
  }>;
}

export interface EnphaseTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  token_type?: string;
}
