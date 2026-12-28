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

const RATE_LIMIT_HEADER_PATTERN =
  /^(retry-after|ratelimit|x-ratelimit|x-rate-limit|x-quota|x-api-quota|x-enphase-|x-remaining)/i;

/**
 * Extracts only rate-limit / quota-related response headers for safe observability logging.
 * Never captures auth headers, cookies, or tokens.
 */
export function extractRateLimitHeaders(headers: Headers): Record<string, string> {
  const captured: Record<string, string> = {};
  headers.forEach((value, key) => {
    if (RATE_LIMIT_HEADER_PATTERN.test(key)) {
      captured[key.toLowerCase()] = value;
    }
  });
  return captured;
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
  path: string,
  status: number,
  hitsUsed: number,
  cap: number,
  rateLimitHeaders: Record<string, string>,
): void {
  const entry = {
    event: "enphase_upstream_response",
    path, // Path only — never includes ?key=ENPHASE_API_KEY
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

async function callEnphaseApi(
  env: Env,
  path: string,
  accessToken: string,
  deps: EnphaseClientDeps = {},
): Promise<{ response: Response; hitsUsed: number }> {
  const fetchFn = deps.fetchFn ?? fetch;
  const nowMs = (deps.nowFn ?? Date.now)();

  const cap = getMonthlyHitCap(env);
  const currentHits = await getMonthlyHits(env.ENPHASE_KV, nowMs);
  if (cap > 0 && currentHits >= cap) {
    throw new MonthlyQuotaExceededError(currentHits, cap);
  }

  const url = assertEnphaseUrl(`${ENPHASE_API_ORIGIN}${path}`);
  url.searchParams.set("key", env.ENPHASE_API_KEY.trim());

  // Increment hit counter right before/as we issue the outbound call so quota is strictly respected.
  const hitsUsed = await incrementMonthlyHits(env.ENPHASE_KV, 1, nowMs);

  const response = await fetchFn(url.toString(), {
    method: "GET",
    headers: {
      Authorization: `Bearer ${accessToken}`,
      Accept: "application/json",
    },
  });

  const rateLimitHeaders = extractRateLimitHeaders(response.headers);
  logUpstreamResponse(path, response.status, hitsUsed, cap, rateLimitHeaders);

  await setLastUpstreamRecord(env.ENPHASE_KV, {
    at: new Date(nowMs).toISOString(),
    path,
    status: response.status,
    ok: response.ok,
    rateLimitHeaders,
    ...(response.ok ? {} : { errorSummary: `HTTP ${response.status} from ${path}` }),
  });

  if (response.status === 429) {
    const retryAfterSeconds = parseRetryAfterSeconds(
      response.headers.get("Retry-After"),
      nowMs,
      getRateLimitCooldownSeconds(env),
    );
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

  return { response, hitsUsed };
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
  const { response } = await callEnphaseApi(env, "/api/v4/systems", accessToken, deps);
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new EnphaseApiError(
      response.status,
      `Failed to list Enphase systems (HTTP ${response.status}): ${body.slice(0, 200)}`,
    );
  }

  const payload = (await response.json()) as EnphaseSystemsListResponse;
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
 * Uses `powr` directly if present; otherwise converts interval `enwh` using the
 * observed interval duration (defaulting to Enphase's 15-minute / 900s interval).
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
        latest.end_at > prev.end_at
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

/**
 * Polls Enphase API v4 for normalized solar production and (when present) consumption telemetry.
 *
 * Quota strategy for free Watt tier (1,000 hits/month):
 * 1. `GET /api/v4/systems/{system_id}/summary` (1 hit) provides current production watts,
 *    today's energy (Wh), lifetime energy (Wh), and last report timestamp.
 * 2. Only falls back to `/telemetry/production_micro` if `summary.current_power` is absent.
 * 3. Calls `/telemetry/consumption_meter` (1 hit) unless the system was already detected as
 *    having no consumption CTs (cached for 24h) or remaining monthly quota only allows 1 hit.
 */
export async function fetchNormalizedTelemetry(
  env: Env,
  systemId: string,
  accessToken: string,
  deps: EnphaseClientDeps = {},
): Promise<TelemetryFetchResult> {
  const nowMs = (deps.nowFn ?? Date.now)();
  const encodedSystemId = encodeURIComponent(systemId);

  // 1. Primary summary call (1 hit)
  const summaryCall = await callEnphaseApi(
    env,
    `/api/v4/systems/${encodedSystemId}/summary`,
    accessToken,
    deps,
  );
  let hitsUsed = summaryCall.hitsUsed;

  if (!summaryCall.response.ok) {
    const body = await summaryCall.response.text().catch(() => "");
    throw new EnphaseApiError(
      summaryCall.response.status,
      `Enphase summary endpoint failed (HTTP ${summaryCall.response.status}): ${body.slice(0, 200)}`,
    );
  }

  const summary = (await summaryCall.response.json()) as EnphaseSystemSummaryResponse;

  let productionWatts: number | null =
    typeof summary.current_power === "number" && Number.isFinite(summary.current_power)
      ? Math.max(0, Math.round(summary.current_power))
      : null;

  const cap = getMonthlyHitCap(env);
  const hasQuotaRoom = (used: number): boolean => cap === 0 || used < cap;

  // 2. Fallback to production_micro only if summary omitted current_power and quota allows
  if (productionWatts === null && hasQuotaRoom(hitsUsed)) {
    const prodCall = await callEnphaseApi(
      env,
      `/api/v4/systems/${encodedSystemId}/telemetry/production_micro`,
      accessToken,
      deps,
    );
    hitsUsed = prodCall.hitsUsed;
    if (prodCall.response.ok) {
      const prodData = (await prodCall.response.json()) as EnphaseProductionMicroResponse;
      productionWatts = extractLatestWatts(prodData.intervals);
    }
  }

  // 3. Optional consumption_meter call (gracefully handles systems without consumption CTs)
  let consumptionWatts: number | null = null;
  const skipConsumption = await hasNoConsumptionCtFlag(env.ENPHASE_KV);
  if (!skipConsumption && hasQuotaRoom(hitsUsed)) {
    const consCall = await callEnphaseApi(
      env,
      `/api/v4/systems/${encodedSystemId}/telemetry/consumption_meter`,
      accessToken,
      deps,
    );
    hitsUsed = consCall.hitsUsed;

    if (consCall.response.ok) {
      const consData = (await consCall.response.json()) as EnphaseConsumptionMeterResponse;
      consumptionWatts = extractLatestWatts(consData.intervals);
      if (consumptionWatts === null && (!consData.intervals || consData.intervals.length === 0)) {
        await setNoConsumptionCtFlag(env.ENPHASE_KV);
      }
    } else if (consCall.response.status === 404 || consCall.response.status === 422) {
      // System has no consumption CT installed — cache negative flag for 24h to save Watt-tier hits.
      await setNoConsumptionCtFlag(env.ENPHASE_KV);
    }
  }

  const reportMs =
    typeof summary.last_report_at === "number" && summary.last_report_at > 0
      ? summary.last_report_at * 1000
      : nowMs;

  return {
    telemetry: {
      timestamp: new Date(reportMs).toISOString(),
      productionWatts: productionWatts ?? 0,
      consumptionWatts,
      energyTodayWh:
        typeof summary.energy_today === "number" && Number.isFinite(summary.energy_today)
          ? Math.max(0, Math.round(summary.energy_today))
          : 0,
      lifetimeWh:
        typeof summary.energy_lifetime === "number" && Number.isFinite(summary.energy_lifetime)
          ? Math.max(0, Math.round(summary.energy_lifetime))
          : 0,
    },
    hitsUsed,
  };
}
