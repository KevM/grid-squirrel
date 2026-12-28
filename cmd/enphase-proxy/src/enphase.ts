import {
  getMonthlyHitCap,
  getMonthlyHits,
  getRateLimitCooldownSeconds,
  hasNoConsumptionCtFlag,
  incrementMonthlyHits,
  setLastUpstreamRecord,
  setNoConsumptionCtFlag,
  setUpstreamCooldown,
} from "./quota.js";
import { assertEnphaseUrl, ENPHASE_API_ORIGIN } from "./security.js";
import type {
  EnphaseConsumptionMeterResponse,
  EnphaseProductionMicroResponse,
  EnphaseSystemsListResponse,
  EnphaseSystemSummaryResponse,
  EnphaseTelemetryInterval,
  Env,
  LastUpstreamRecord,
  NormalizedTelemetry,
  StoredSystemInfo,
} from "./types.js";

export interface EnphaseClientDeps {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
}

export class MonthlyQuotaExceededError extends Error {
  readonly hitsUsed: number;
  readonly hitCap: number;

  constructor(hitsUsed: number, hitCap: number) {
    super(`Monthly Enphase upstream hit cap reached (${hitsUsed}/${hitCap}).`);
    this.name = "MonthlyQuotaExceededError";
    this.hitsUsed = hitsUsed;
    this.hitCap = hitCap;
  }
}

export class EnphaseApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "EnphaseApiError";
    this.status = status;
  }
}

export class UpstreamRateLimitError extends Error {
  readonly retryAfterSeconds: number;
  readonly observedHeaders: Record<string, string>;
  readonly hitsUsed: number;

  constructor(
    retryAfterSeconds: number,
    observedHeaders: Record<string, string>,
    hitsUsed: number,
  ) {
    super(`Enphase API returned HTTP 429 (cooldown ${retryAfterSeconds}s).`);
    this.name = "UpstreamRateLimitError";
    this.retryAfterSeconds = retryAfterSeconds;
    this.observedHeaders = observedHeaders;
    this.hitsUsed = hitsUsed;
  }
}

/** Explicit allowlist of standard quota / rate-limit headers safe to log and store. */
const ALLOWED_RATE_LIMIT_HEADERS = new Set([
  "retry-after",
  "ratelimit-limit",
  "ratelimit-remaining",
  "ratelimit-reset",
  "x-ratelimit-limit",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
  "x-rate-limit-limit",
  "x-rate-limit-remaining",
  "x-rate-limit-reset",
]);

/** Standard Enphase telemetry interval durations in seconds (5-min or 15-min). */
const VALID_INTERVAL_SECONDS = new Set([300, 900]);

/**
 * Extracts only explicitly allowlisted rate-limit / quota response headers.
 * Never captures auth headers, cookies, tokens, or arbitrary vendor headers.
 */
export function extractRateLimitHeaders(headers: Headers): Record<string, string> {
  const captured: Record<string, string> = {};
  headers.forEach((value, key) => {
    const normalized = key.toLowerCase();
    if (ALLOWED_RATE_LIMIT_HEADERS.has(normalized)) {
      captured[normalized] = value;
    }
  });
  return captured;
}

/**
 * Normalizes a system-scoped Enphase API path so the raw `system_id` never appears
 * in structured logs or `/v1/diagnostics`.
 */
export function redactSystemIdPath(path: string): string {
  return path.replace(/^\/api\/v4\/systems\/[^/]+/, "/api/v4/systems/{system_id}");
}

/**
 * Parses an HTTP `Retry-After` header (either integer seconds or HTTP-date).
 */
export function parseRetryAfterSeconds(
  rawHeader: string | null,
  nowMs: number,
  fallbackSeconds: number,
): number {
  if (!rawHeader) return fallbackSeconds;
  const trimmed = rawHeader.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return parsed > 0 ? parsed : fallbackSeconds;
  }
  const dateMs = Date.parse(trimmed);
  if (Number.isFinite(dateMs) && dateMs > nowMs) {
    return Math.max(1, Math.ceil((dateMs - nowMs) / 1000));
  }
  return fallbackSeconds;
}

function logUpstreamResponse(
  redactedPath: string,
  status: number,
  hitsUsed: number,
  cap: number,
  rateLimitHeaders: Record<string, string>,
): void {
  const entry = {
    event: "enphase_upstream_response",
    path: redactedPath, // Path only — never includes ?key=ENPHASE_API_KEY or raw system_id
    status,
    hitsUsedMonth: hitsUsed,
    monthlyHitCap: cap === 0 ? "unlimited" : cap,
    rateLimitHeaders,
  };
  if (status === 429 || status >= 500) {
    console.warn(JSON.stringify(entry));
  } else {
    console.log(JSON.stringify(entry));
  }
}

interface UpstreamBatchTracker {
  initialHits: number;
  hitsDelta: number;
  cap: number;
  lastRecord: LastUpstreamRecord | null;
}

async function performSingleUpstreamCall(
  env: Env,
  path: string,
  accessToken: string,
  tracker: UpstreamBatchTracker,
  deps: EnphaseClientDeps = {},
): Promise<Response> {
  const fetchFn = deps.fetchFn ?? fetch;
  const nowMs = (deps.nowFn ?? Date.now)();

  const projectedHits = tracker.initialHits + tracker.hitsDelta;
  if (tracker.cap > 0 && projectedHits >= tracker.cap) {
    throw new MonthlyQuotaExceededError(projectedHits, tracker.cap);
  }

  const url = assertEnphaseUrl(`${ENPHASE_API_ORIGIN}${path}`);
  url.searchParams.set("key", env.ENPHASE_API_KEY.trim());

  tracker.hitsDelta += 1;
  const hitsUsed = tracker.initialHits + tracker.hitsDelta;
  const redactedPath = redactSystemIdPath(path);

  const response = await fetchFn(url.toString(), {
    method: "GET",
    redirect: "manual",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  const rateLimitHeaders = extractRateLimitHeaders(response.headers);
  logUpstreamResponse(redactedPath, response.status, hitsUsed, tracker.cap, rateLimitHeaders);

  tracker.lastRecord = {
    at: new Date(nowMs).toISOString(),
    path: redactedPath,
    status: response.status,
    ok: response.ok,
    rateLimitHeaders,
    ...(response.ok ? {} : { errorSummary: `HTTP ${response.status} from ${redactedPath}` }),
  };

  if (response.status >= 300 && response.status < 400) {
    throw new EnphaseApiError(
      response.status,
      `Enphase API returned disallowed redirect (HTTP ${response.status}).`,
    );
  }

  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(
      response.headers.get("Retry-After"),
      nowMs,
      getRateLimitCooldownSeconds(env),
    );
    // Persist cooldown immediately before throwing so subsequent requests back off.
    await setUpstreamCooldown(
      env.ENPHASE_KV,
      {
        untilMs: nowMs + retryAfterSeconds * 1000,
        retryAfterSeconds,
        recordedAt: new Date(nowMs).toISOString(),
        observedHeaders: rateLimitHeaders,
      },
      retryAfterSeconds,
    );
    throw new UpstreamRateLimitError(retryAfterSeconds, rateLimitHeaders, hitsUsed);
  }

  return response;
}

/**
 * Flushes batched monthly hit delta and last-upstream diagnostic record with at most
 * ONE KV write per key per operation, respecting Cloudflare KV's 1 write/sec per-key limit.
 */
async function flushUpstreamBatch(
  env: Env,
  tracker: UpstreamBatchTracker,
  nowMs: number,
): Promise<number> {
  let finalHits = tracker.initialHits;
  if (tracker.hitsDelta > 0) {
    finalHits = await incrementMonthlyHits(env.ENPHASE_KV, tracker.hitsDelta, nowMs);
  }
  if (tracker.lastRecord) {
    // Diagnostic persistence is best-effort and must never break telemetry or cooldown handling.
    await setLastUpstreamRecord(env.ENPHASE_KV, tracker.lastRecord).catch(() => {});
  }
  return finalHits;
}

async function safeParseJson<T>(response: Response, label: string): Promise<T> {
  try {
    return (await response.json()) as T;
  } catch {
    throw new EnphaseApiError(response.status, `${label} returned malformed JSON.`);
  }
}

/**
 * Fetches the owner's primary Enphase system (name + system_id) and all available systems
 * via GET /api/v4/systems.
 */
export async function fetchPrimarySystemInfo(
  env: Env,
  accessToken: string,
  deps: EnphaseClientDeps = {},
): Promise<StoredSystemInfo> {
  const nowMs = (deps.nowFn ?? Date.now)();
  const tracker: UpstreamBatchTracker = {
    initialHits: await getMonthlyHits(env.ENPHASE_KV, nowMs),
    hitsDelta: 0,
    cap: getMonthlyHitCap(env),
    lastRecord: null,
  };

  let response: Response;
  try {
    response = await performSingleUpstreamCall(env, "/api/v4/systems", accessToken, tracker, deps);
  } finally {
    await flushUpstreamBatch(env, tracker, nowMs);
  }

  if (!response.ok) {
    throw new EnphaseApiError(
      response.status,
      `Failed to list Enphase systems (HTTP ${response.status}).`,
    );
  }

  const payload = await safeParseJson<EnphaseSystemsListResponse>(response, "Enphase systems endpoint");
  const systems = payload.systems ?? [];
  if (systems.length === 0) {
    throw new Error("No Enphase systems found for the authorized account.");
  }

  const primary = systems.find((s) => s.status === "normal") ?? systems[0];
  if (!primary || typeof primary.system_id !== "number") {
    throw new Error("Enphase systems response did not contain a valid system_id.");
  }

  return {
    systemId: String(primary.system_id),
    name: primary.name?.trim() || undefined,
    availableSystems: systems.map((s) => ({
      systemId: String(s.system_id),
      name: s.name?.trim() || undefined,
      status: s.status?.trim() || undefined,
    })),
  };
}

/**
 * Fetches the owner's primary Enphase `system_id` via GET /api/v4/systems.
 */
export async function fetchPrimarySystemId(
  env: Env,
  accessToken: string,
  deps: EnphaseClientDeps = {},
): Promise<string> {
  const info = await fetchPrimarySystemInfo(env, accessToken, deps);
  return info.systemId;
}

/**
 * Extracts average power in watts from the latest telemetry interval.
 * Uses `powr` directly if present; otherwise converts interval `enwh` using a validated
 * standard Enphase interval duration (300s or 900s, defaulting to 900s on reporting gaps).
 */
export function extractLatestWatts(intervals: EnphaseTelemetryInterval[] | undefined): number | null {
  if (!intervals || intervals.length === 0) {
    return null;
  }

  const latest = intervals[intervals.length - 1];
  if (!latest) {
    return null;
  }

  if (typeof latest.powr === "number" && Number.isFinite(latest.powr)) {
    return Math.max(0, Math.round(latest.powr));
  }

  if (typeof latest.enwh === "number" && Number.isFinite(latest.enwh)) {
    let intervalSeconds = 900; // Default 15-minute Enphase telemetry interval
    if (intervals.length >= 2) {
      const prev = intervals[intervals.length - 2];
      if (
        prev &&
        typeof prev.end_at === "number" &&
        typeof latest.end_at === "number" &&
        VALID_INTERVAL_SECONDS.has(latest.end_at - prev.end_at)
      ) {
        intervalSeconds = latest.end_at - prev.end_at;
      }
    }
    return Math.max(0, Math.round((latest.enwh * 3600) / intervalSeconds));
  }

  return null;
}

export interface TelemetryFetchResult {
  telemetry: Omit<NormalizedTelemetry, "cached" | "cacheAgeSeconds" | "stale" | "warning">;
  hitsUsed: number;
}

export interface TelemetryFetchOptions {
  /** Optional single-retry callback invoked if `/summary` returns HTTP 401. */
  onUnauthorizedRefresh?: () => Promise<string>;
}

/**
 * Polls Enphase API v4 for normalized solar production and (when present) consumption telemetry.
 *
 * Quota & KV write strategy for free Watt tier (1,000 hits/month) and Cloudflare KV (1 write/sec per key):
 * 1. `GET /api/v4/systems/{system_id}/summary` (1 hit) provides current production watts,
 *    today's energy (Wh), lifetime energy (Wh), and last report timestamp.
 *    If Enphase returns 401 and `onUnauthorizedRefresh` is provided, refreshes once and retries
 *    within the same batch tracker so monthly hits are still flushed only ONCE.
 * 2. Only falls back to `/telemetry/production_micro` if `summary.current_power` is absent.
 * 3. Calls `/telemetry/consumption_meter` (1 hit) unless the system returned 404/422 within
 *    the last 24h (scoped per `systemId`) or remaining monthly quota has no room.
 * 4. Flushes monthly hit count and `diag:last_upstream` once at the end of the fetch.
 */
export async function fetchNormalizedTelemetry(
  env: Env,
  systemId: string,
  accessToken: string,
  deps: EnphaseClientDeps = {},
  options: TelemetryFetchOptions = {},
): Promise<TelemetryFetchResult> {
  const nowMs = (deps.nowFn ?? Date.now)();
  const encodedSystemId = encodeURIComponent(systemId);
  const tracker: UpstreamBatchTracker = {
    initialHits: await getMonthlyHits(env.ENPHASE_KV, nowMs),
    hitsDelta: 0,
    cap: getMonthlyHitCap(env),
    lastRecord: null,
  };

  const hasQuotaRoom = (): boolean =>
    tracker.cap === 0 || tracker.initialHits + tracker.hitsDelta < tracker.cap;

  let activeToken = accessToken;
  let summary: EnphaseSystemSummaryResponse;
  let productionWatts: number | null;
  let consumptionWatts: number | null = null;
  let finalHits = tracker.initialHits;

  try {
    // 1. Primary summary call (1 hit; optional single 401 refresh retry inside same tracker)
    let summaryRes = await performSingleUpstreamCall(
      env,
      `/api/v4/systems/${encodedSystemId}/summary`,
      activeToken,
      tracker,
      deps,
    );

    if (summaryRes.status === 401 && options.onUnauthorizedRefresh) {
      activeToken = await options.onUnauthorizedRefresh();
      summaryRes = await performSingleUpstreamCall(
        env,
        `/api/v4/systems/${encodedSystemId}/summary`,
        activeToken,
        tracker,
        deps,
      );
    }

    if (!summaryRes.ok) {
      throw new EnphaseApiError(
        summaryRes.status,
        `Enphase summary endpoint failed (HTTP ${summaryRes.status}).`,
      );
    }

    summary = await safeParseJson<EnphaseSystemSummaryResponse>(summaryRes, "Enphase summary endpoint");

    productionWatts =
      typeof summary.current_power === "number" && Number.isFinite(summary.current_power)
        ? Math.max(0, Math.round(summary.current_power))
        : null;

    // 2. Fallback to production_micro only if summary omitted current_power and quota allows
    if (productionWatts === null && hasQuotaRoom()) {
      const prodRes = await performSingleUpstreamCall(
        env,
        `/api/v4/systems/${encodedSystemId}/telemetry/production_micro`,
        activeToken,
        tracker,
        deps,
      );
      if (prodRes.ok) {
        const prodData = await safeParseJson<EnphaseProductionMicroResponse>(
          prodRes,
          "Enphase production_micro endpoint",
        );
        productionWatts = extractLatestWatts(prodData.intervals);
      }
    }

    // 3. Optional consumption_meter call (gracefully handles systems without consumption CTs)
    const skipConsumption = await hasNoConsumptionCtFlag(env.ENPHASE_KV, systemId);
    if (!skipConsumption && hasQuotaRoom()) {
      const consRes = await performSingleUpstreamCall(
        env,
        `/api/v4/systems/${encodedSystemId}/telemetry/consumption_meter`,
        activeToken,
        tracker,
        deps,
      );

      if (consRes.ok) {
        const consData = await safeParseJson<EnphaseConsumptionMeterResponse>(
          consRes,
          "Enphase consumption_meter endpoint",
        );
        // Empty intervals on 200 OK can happen daily around local midnight — do NOT set no-CT flag.
        consumptionWatts = extractLatestWatts(consData.intervals);
      } else if (consRes.status === 404 || consRes.status === 422) {
        // Confirmed no consumption CT installed — cache negative flag for 24h scoped to systemId.
        await setNoConsumptionCtFlag(env.ENPHASE_KV, systemId);
      }
    }
  } finally {
    finalHits = await flushUpstreamBatch(env, tracker, nowMs);
  }

  const reportMs =
    typeof summary.last_report_at === "number" && summary.last_report_at > 0
      ? summary.last_report_at * 1000
      : nowMs;

  return {
    telemetry: {
      timestamp: new Date(reportMs).toISOString(),
      productionWatts,
      consumptionWatts,
      energyTodayWh:
        typeof summary.energy_today === "number" && Number.isFinite(summary.energy_today)
          ? Math.max(0, Math.round(summary.energy_today))
          : null,
      lifetimeWh:
        typeof summary.energy_lifetime === "number" && Number.isFinite(summary.energy_lifetime)
          ? Math.max(0, Math.round(summary.energy_lifetime))
          : null,
    },
    hitsUsed: finalHits,
  };
}
