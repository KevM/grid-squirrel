import {
  EnphaseApiError,
  fetchNormalizedTelemetry,
  fetchPrimarySystemInfo,
  MonthlyQuotaExceededError,
  type TelemetryFetchResult,
  UpstreamRateLimitError,
} from "./enphase.js";
import {
  commitOAuthConnection,
  consumeOAuthState,
  createAuthorizationSession,
  exchangeCodeForTokens,
  getConfiguredSystemId,
  getMissingSecrets,
  getStoredSystemInfo,
  getStoredTokens,
  getValidAccessToken,
  needsTokenRefresh,
  NotAuthorizedError,
  OAUTH_NONCE_COOKIE_NAME,
} from "./oauth.js";
import { renderOAuthLoginPage, renderOAuthResultPage, renderSetupHomePage } from "./pages.js";
import {
  consumeForceRefreshQuota,
  getCachedTelemetry,
  getCacheTtlSeconds,
  getForceRefreshesUsedThisHour,
  getForceRefreshLimitPerHour,
  getLastRefreshError,
  getLastUpstreamRecord,
  getMonthlyHitCap,
  getMonthlyHits,
  getUpstreamCooldown,
  getUtcMonthBucket,
  hasNoConsumptionCtFlag,
  setCachedTelemetry,
} from "./quota.js";
import {
  applyCorsHeaders,
  evaluateCors,
  getCookie,
  verifyBearerAuth,
  verifyProxyTokenValue,
} from "./security.js";
import {
  PROXY_VERSION,
  type DiagnosticsResponse,
  type Env,
  type NormalizedTelemetry,
  type StoredSystemInfo,
} from "./types.js";

export interface WorkerDependencies {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

/** In-isolate deduplication for concurrent non-forced telemetry fetches per systemId. */
const inFlightTelemetryFetches = new Map<string, Promise<TelemetryFetchResult>>();

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
  allowOrigin: string | null = null,
): Response {
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Proxy-Version": PROXY_VERSION,
    ...extraHeaders,
  });
  applyCorsHeaders(headers, allowOrigin);
  return new Response(JSON.stringify(body), { status, headers });
}

function buildNonceCookieHeader(requestUrl: URL, nonce: string, maxAgeSeconds: number): string {
  const isLocalHttp =
    requestUrl.protocol === "http:" &&
    (requestUrl.hostname === "127.0.0.1" || requestUrl.hostname === "localhost");
  const secureFlag = isLocalHttp ? "" : "; Secure";
  return `${OAUTH_NONCE_COOKIE_NAME}=${nonce}; HttpOnly; SameSite=Lax; Path=/oauth/callback; Max-Age=${maxAgeSeconds}${secureFlag}`;
}

async function handleSetupHome(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const [tokens, systemId] = await Promise.all([
    getStoredTokens(env.ENPHASE_KV),
    getConfiguredSystemId(env),
  ]);
  return renderSetupHomePage({
    originUrl: url.origin,
    secretsConfigured: getMissingSecrets(env).length === 0,
    authorized: tokens !== null,
    systemIdConfigured: systemId !== null,
  });
}

async function handleHealth(env: Env, allowOrigin: string | null): Promise<Response> {
  const [tokens, systemId] = await Promise.all([
    getStoredTokens(env.ENPHASE_KV),
    getConfiguredSystemId(env),
  ]);

  return jsonResponse(
    {
      status: "ok",
      version: PROXY_VERSION,
      authorized: tokens !== null,
      systemIdConfigured: systemId !== null,
    },
    200,
    {},
    allowOrigin,
  );
}

async function handleOAuthLoginGet(env: Env): Promise<Response> {
  const tokens = await getStoredTokens(env.ENPHASE_KV);
  return renderOAuthLoginPage({ alreadyAuthorized: tokens !== null });
}

async function handleOAuthLoginPost(
  request: Request,
  env: Env,
  deps: WorkerDependencies,
): Promise<Response> {
  const url = new URL(request.url);
  const hasBearerHeader = request.headers.has("Authorization");
  let ownerVerified = false;

  if (hasBearerHeader) {
    ownerVerified = await verifyBearerAuth(request, env);
  } else {
    const contentType = request.headers.get("Content-Type") ?? "";
    if (contentType.toLowerCase().includes("application/x-www-form-urlencoded")) {
      const formText = await request.text();
      const params = new URLSearchParams(formText);
      const token = params.get("token") ?? "";
      ownerVerified = await verifyProxyTokenValue(token, env);
    }
  }

  if (!ownerVerified) {
    console.warn(
      JSON.stringify({
        event: "inbound_auth_rejected",
        path: "/oauth/login",
        hasAuthHeader: hasBearerHeader,
      }),
    );
    if (hasBearerHeader) {
      return jsonResponse(
        {
          error: "unauthorized",
          action: "check_proxy_auth_token",
          message: "Valid Authorization: Bearer token required to initiate OAuth.",
        },
        401,
        { "WWW-Authenticate": 'Bearer realm="enphase-grid-squirrel-proxy"' },
      );
    }
    const tokens = await getStoredTokens(env.ENPHASE_KV);
    return renderOAuthLoginPage(
      {
        alreadyAuthorized: tokens !== null,
        errorMessage: "Invalid Proxy Auth Token. Check PROXY_AUTH_TOKEN and try again.",
      },
      401,
    );
  }

  try {
    const nowMs = (deps.nowFn ?? Date.now)();
    const { authUrl, nonce } = await createAuthorizationSession(env, nowMs);
    return new Response(null, {
      status: 303,
      headers: {
        Location: authUrl,
        "Cache-Control": "no-store",
        "Set-Cookie": buildNonceCookieHeader(url, nonce, 600),
      },
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Unable to start OAuth flow.";
    return renderOAuthResultPage({
      title: "Configuration Error",
      message: msg,
      success: false,
    });
  }
}

async function handleOAuthCallback(
  request: Request,
  env: Env,
  deps: WorkerDependencies,
): Promise<Response> {
  const url = new URL(request.url);
  const clearCookieHeaders = {
    "Set-Cookie": buildNonceCookieHeader(url, "", 0),
  };

  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    console.warn(
      JSON.stringify({
        event: "oauth_callback",
        outcome: "declined",
        error: errorParam.slice(0, 64),
      }),
    );
    return renderOAuthResultPage({
      title: "Enphase Authorization Declined",
      message: "Enphase authorization was cancelled or declined.",
      success: false,
      extraHeaders: clearCookieHeaders,
    });
  }

  const code = url.searchParams.get("code")?.trim();
  const state = url.searchParams.get("state")?.trim();
  if (!code || !state) {
    console.warn(JSON.stringify({ event: "oauth_callback", outcome: "missing_params" }));
    return renderOAuthResultPage({
      title: "Invalid Callback Request",
      message: "Missing required OAuth `code` or `state` query parameter.",
      success: false,
      extraHeaders: clearCookieHeaders,
    });
  }

  const cookieNonce = getCookie(request, OAUTH_NONCE_COOKIE_NAME);
  const stateValid = await consumeOAuthState(env.ENPHASE_KV, state, cookieNonce);
  if (!stateValid) {
    console.warn(
      JSON.stringify({
        event: "oauth_callback",
        outcome: "invalid_state_or_session",
        hasCookieNonce: cookieNonce !== null,
      }),
    );
    return renderOAuthResultPage({
      title: "Invalid or Expired Session",
      message:
        "The OAuth state or browser session was missing, expired, or already used. Please restart from /oauth/login in the same browser.",
      success: false,
      extraHeaders: clearCookieHeaders,
    });
  }

  try {
    // Exchange code first in memory, then validate system discovery BEFORE committing to KV
    // so a failed discovery never leaves a half-committed state or clobbers a working connection.
    const tokens = await exchangeCodeForTokens(env, code, deps);

    const overrideId = env.ENPHASE_SYSTEM_ID?.trim() || null;
    let systemInfo: StoredSystemInfo;
    if (overrideId) {
      systemInfo = { systemId: overrideId };
    } else {
      systemInfo = await fetchPrimarySystemInfo(env, tokens.access_token, deps);
    }

    await commitOAuthConnection(env.ENPHASE_KV, tokens, systemInfo);

    console.log(
      JSON.stringify({
        event: "oauth_callback",
        outcome: "success",
        availableSystemsCount: systemInfo.availableSystems?.length ?? 1,
        usedOverride: overrideId !== null,
      }),
    );

    return renderOAuthResultPage({
      title: "Enphase Account Connected",
      message:
        "Authorization succeeded and your Enphase system is ready to serve cached telemetry to Grid Squirrel.",
      success: true,
      systemInfo,
      extraHeaders: clearCookieHeaders,
    });
  } catch (err) {
    const safeMsg = err instanceof Error ? err.message : "OAuth authorization failed.";
    console.warn(
      JSON.stringify({
        event: "oauth_callback",
        outcome: "error",
        message: safeMsg.slice(0, 160),
      }),
    );
    return renderOAuthResultPage({
      title: "Authorization Failed",
      message: safeMsg,
      success: false,
      extraHeaders: clearCookieHeaders,
    });
  }
}

async function handleDiagnostics(
  request: Request,
  env: Env,
  deps: WorkerDependencies,
  allowOrigin: string | null,
): Promise<Response> {
  const authorized = await verifyBearerAuth(request, env);
  if (!authorized) {
    console.warn(
      JSON.stringify({
        event: "inbound_auth_rejected",
        path: "/v1/diagnostics",
        hasAuthHeader: request.headers.has("Authorization"),
      }),
    );
    return jsonResponse(
      {
        error: "unauthorized",
        action: "check_proxy_auth_token",
        message: "Valid Authorization: Bearer token required.",
      },
      401,
      { "WWW-Authenticate": 'Bearer realm="enphase-grid-squirrel-proxy"' },
      allowOrigin,
    );
  }

  const nowMs = (deps.nowFn ?? Date.now)();
  const [
    tokens,
    systemInfo,
    hitsUsedMonth,
    forceRefreshesUsedThisHour,
    upstreamCooldown,
    lastUpstream,
    lastRefreshError,
  ] = await Promise.all([
    getStoredTokens(env.ENPHASE_KV),
    getStoredSystemInfo(env),
    getMonthlyHits(env.ENPHASE_KV, nowMs),
    getForceRefreshesUsedThisHour(env.ENPHASE_KV, nowMs),
    getUpstreamCooldown(env.ENPHASE_KV, nowMs),
    getLastUpstreamRecord(env.ENPHASE_KV),
    getLastRefreshError(env.ENPHASE_KV),
  ]);

  const [noConsumptionCt, cachedRecord] = systemInfo
    ? await Promise.all([
        hasNoConsumptionCtFlag(env.ENPHASE_KV, systemInfo.systemId),
        getCachedTelemetry(env.ENPHASE_KV, systemInfo.systemId),
      ])
    : [false, null];

  const monthlyHitCap = getMonthlyHitCap(env);
  const corsConfigured = (env.ALLOWED_ORIGINS ?? "").trim().length > 0;

  const payload: DiagnosticsResponse = {
    version: PROXY_VERSION,
    configCheck: {
      hasApiKey: Boolean(env.ENPHASE_API_KEY?.trim()),
      hasClientId: Boolean(env.ENPHASE_CLIENT_ID?.trim()),
      hasClientSecret: Boolean(env.ENPHASE_CLIENT_SECRET?.trim()),
      hasRedirectUri: Boolean(env.ENPHASE_REDIRECT_URI?.trim()),
      hasProxyAuthToken: Boolean(env.PROXY_AUTH_TOKEN?.trim()),
      corsMode: corsConfigured ? "allowlist" : "deny_all_browser_origins",
    },
    oauth: {
      authorized: tokens !== null,
      tokenExpiresAt: tokens ? new Date(tokens.expires_at).toISOString() : null,
      needsRefresh: tokens ? needsTokenRefresh(tokens, nowMs) : false,
      lastRefreshedAt: tokens?.updated_at ?? null,
      lastRefreshError,
    },
    system: {
      systemIdConfigured: systemInfo !== null,
      systemName: systemInfo?.name ?? null,
      availableSystemsCount: systemInfo?.availableSystems?.length ?? (systemInfo ? 1 : null),
      hasConsumptionCt: !noConsumptionCt,
    },
    quota: {
      monthBucket: getUtcMonthBucket(nowMs),
      hitsUsedMonth,
      monthlyHitCap: monthlyHitCap === 0 ? "unlimited" : monthlyHitCap,
      forceRefreshesUsedThisHour,
      forceRefreshLimitPerHour: getForceRefreshLimitPerHour(env),
      activeCooldownUntil: upstreamCooldown ? new Date(upstreamCooldown.untilMs).toISOString() : null,
    },
    cache: {
      hasCachedTelemetry: cachedRecord !== null,
      cacheAgeSeconds: cachedRecord
        ? Math.max(0, Math.floor((nowMs - cachedRecord.fetchedAtMs) / 1000))
        : null,
      cacheTtlSeconds: getCacheTtlSeconds(env),
    },
    lastUpstream,
  };

  return jsonResponse(payload, 200, {}, allowOrigin);
}

async function fetchTelemetryWithSingleAuthRetry(
  env: Env,
  systemId: string,
  deps: WorkerDependencies,
): Promise<TelemetryFetchResult> {
  const accessToken = await getValidAccessToken(env, deps);
  try {
    return await fetchNormalizedTelemetry(env, systemId, accessToken, deps);
  } catch (err) {
    if (err instanceof EnphaseApiError && err.status === 401) {
      // Token may have been revoked early or clock-skewed — force one refresh and retry once.
      const refreshedToken = await getValidAccessToken(env, deps, { forceRefresh: true });
      return await fetchNormalizedTelemetry(env, systemId, refreshedToken, deps);
    }
    throw err;
  }
}

async function handleTelemetry(
  request: Request,
  env: Env,
  deps: WorkerDependencies,
  allowOrigin: string | null,
): Promise<Response> {
  const authorized = await verifyBearerAuth(request, env);
  if (!authorized) {
    console.warn(
      JSON.stringify({
        event: "inbound_auth_rejected",
        path: "/v1/telemetry",
        hasAuthHeader: request.headers.has("Authorization"),
      }),
    );
    return jsonResponse(
      {
        error: "unauthorized",
        action: "check_proxy_auth_token",
        message: "Valid Authorization: Bearer token required.",
      },
      401,
      { "WWW-Authenticate": 'Bearer realm="enphase-grid-squirrel-proxy"' },
      allowOrigin,
    );
  }

  const nowMs = (deps.nowFn ?? Date.now)();
  const cacheTtlSeconds = getCacheTtlSeconds(env);
  const monthlyHitCap = getMonthlyHitCap(env);
  const hitCapHeader = monthlyHitCap === 0 ? "unlimited" : String(monthlyHitCap);
  const url = new URL(request.url);
  const forceRefresh = url.searchParams.get("force") === "true";

  // Resolve systemId and stored tokens BEFORE cache lookup so switching systems never serves stale data from another system.
  const [systemId, storedTokens, currentMonthlyHits, upstreamCooldown] = await Promise.all([
    getConfiguredSystemId(env),
    getStoredTokens(env.ENPHASE_KV),
    getMonthlyHits(env.ENPHASE_KV, nowMs),
    getUpstreamCooldown(env.ENPHASE_KV, nowMs),
  ]);

  if (!systemId || !storedTokens) {
    return jsonResponse(
      {
        error: "not_configured",
        action: "reconnect_oauth",
        message: "Enphase OAuth or system_id is not configured. Complete /oauth/login first.",
      },
      503,
      {
        "X-Upstream-Hits-Month": String(currentMonthlyHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }

  const cachedRecord = await getCachedTelemetry(env.ENPHASE_KV, systemId);
  const cacheAgeSeconds = cachedRecord
    ? Math.max(0, Math.floor((nowMs - cachedRecord.fetchedAtMs) / 1000))
    : null;

  // Serve fresh cache when available and not forcing a refresh
  if (
    cachedRecord &&
    cacheAgeSeconds !== null &&
    !forceRefresh &&
    cacheAgeSeconds < cacheTtlSeconds
  ) {
    const payload: NormalizedTelemetry = {
      ...cachedRecord.telemetry,
      cached: true,
      cacheAgeSeconds,
    };
    return jsonResponse(
      payload,
      200,
      {
        "X-Cache": "HIT",
        "X-Upstream-Hits-Month": String(currentMonthlyHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }

  // Respect active upstream 429 cooldown BEFORE consuming force-refresh quota or calling Enphase
  if (upstreamCooldown) {
    const remainingSeconds = Math.max(1, Math.ceil((upstreamCooldown.untilMs - nowMs) / 1000));
    if (cachedRecord && cacheAgeSeconds !== null) {
      const stalePayload: NormalizedTelemetry = {
        ...cachedRecord.telemetry,
        cached: true,
        cacheAgeSeconds,
        stale: true,
        warning: `Enphase upstream rate-limit cooldown active (${remainingSeconds}s remaining); serving stale cached telemetry.`,
      };
      return jsonResponse(
        stalePayload,
        200,
        {
          "X-Cache": "STALE",
          "Retry-After": String(remainingSeconds),
          "X-Upstream-Hits-Month": String(currentMonthlyHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    return jsonResponse(
      {
        error: "upstream_rate_limited",
        action: "wait_for_cooldown",
        message: `Enphase API returned HTTP 429; retry in ${remainingSeconds}s.`,
        retryAfterSeconds: remainingSeconds,
      },
      429,
      {
        "X-Cache": "MISS",
        "Retry-After": String(remainingSeconds),
        "X-Upstream-Hits-Month": String(currentMonthlyHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }

  // Check monthly upstream hit cap (when enabled: monthlyHitCap > 0) BEFORE consuming force-refresh quota
  if (monthlyHitCap > 0 && currentMonthlyHits >= monthlyHitCap) {
    if (cachedRecord && cacheAgeSeconds !== null) {
      const stalePayload: NormalizedTelemetry = {
        ...cachedRecord.telemetry,
        cached: true,
        cacheAgeSeconds,
        stale: true,
        warning: `Monthly Enphase upstream hit cap reached (${currentMonthlyHits}/${monthlyHitCap}); serving stale cached telemetry.`,
      };
      return jsonResponse(
        stalePayload,
        200,
        {
          "X-Cache": "STALE",
          "X-Upstream-Hits-Month": String(currentMonthlyHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    return jsonResponse(
      {
        error: "monthly_quota_exceeded",
        action: "wait_for_cooldown",
        message: `Monthly Enphase upstream hit cap reached (${currentMonthlyHits}/${monthlyHitCap}) and no cached telemetry is available.`,
      },
      429,
      {
        "X-Cache": "MISS",
        "X-Upstream-Hits-Month": String(currentMonthlyHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }

  // Enforce strict per-hour rate limit on ?force=true (only after all pre-checks confirm we will call upstream)
  if (forceRefresh) {
    const forceDecision = await consumeForceRefreshQuota(env.ENPHASE_KV, env, nowMs);
    if (!forceDecision.allowed) {
      return jsonResponse(
        {
          error: "force_refresh_rate_limited",
          action: "wait_for_cooldown",
          message: `Forced refresh limit reached (${forceDecision.used}/${forceDecision.limit} per hour).`,
          retryAfterSeconds: forceDecision.retryAfterSeconds,
        },
        429,
        {
          "Retry-After": String(forceDecision.retryAfterSeconds),
          "X-RateLimit-Limit": String(forceDecision.limit),
          "X-RateLimit-Remaining": "0",
          "X-Upstream-Hits-Month": String(currentMonthlyHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }
  }

  try {
    let fetchPromise: Promise<TelemetryFetchResult>;
    if (!forceRefresh) {
      const existing = inFlightTelemetryFetches.get(systemId);
      if (existing) {
        fetchPromise = existing;
      } else {
        fetchPromise = fetchTelemetryWithSingleAuthRetry(env, systemId, deps).finally(() => {
          inFlightTelemetryFetches.delete(systemId);
        });
        inFlightTelemetryFetches.set(systemId, fetchPromise);
      }
    } else {
      fetchPromise = fetchTelemetryWithSingleAuthRetry(env, systemId, deps);
    }

    const { telemetry, hitsUsed } = await fetchPromise;

    await setCachedTelemetry(env.ENPHASE_KV, systemId, {
      fetchedAtMs: nowMs,
      telemetry,
    });

    const responsePayload: NormalizedTelemetry = {
      ...telemetry,
      cached: false,
      cacheAgeSeconds: 0,
    };

    return jsonResponse(
      responsePayload,
      200,
      {
        "X-Cache": "MISS",
        "X-Upstream-Hits-Month": String(hitsUsed),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  } catch (err) {
    const latestHits = await getMonthlyHits(env.ENPHASE_KV, nowMs);

    if (err instanceof NotAuthorizedError) {
      return jsonResponse(
        {
          error: "not_configured",
          action: "reconnect_oauth",
          message: err.message,
        },
        503,
        {
          "X-Upstream-Hits-Month": String(latestHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    if (err instanceof UpstreamRateLimitError) {
      if (cachedRecord && cacheAgeSeconds !== null) {
        const stalePayload: NormalizedTelemetry = {
          ...cachedRecord.telemetry,
          cached: true,
          cacheAgeSeconds,
          stale: true,
          warning: `Enphase API returned HTTP 429 (cooldown ${err.retryAfterSeconds}s); serving stale cached telemetry.`,
        };
        return jsonResponse(
          stalePayload,
          200,
          {
            "X-Cache": "STALE",
            "Retry-After": String(err.retryAfterSeconds),
            "X-Upstream-Hits-Month": String(latestHits),
            "X-Upstream-Hit-Cap": hitCapHeader,
          },
          allowOrigin,
        );
      }
      return jsonResponse(
        {
          error: "upstream_rate_limited",
          action: "wait_for_cooldown",
          message: err.message,
          retryAfterSeconds: err.retryAfterSeconds,
        },
        429,
        {
          "Retry-After": String(err.retryAfterSeconds),
          "X-Upstream-Hits-Month": String(latestHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    if (err instanceof MonthlyQuotaExceededError) {
      if (cachedRecord && cacheAgeSeconds !== null) {
        const stalePayload: NormalizedTelemetry = {
          ...cachedRecord.telemetry,
          cached: true,
          cacheAgeSeconds,
          stale: true,
          warning: `Monthly Enphase upstream hit cap reached (${latestHits}/${monthlyHitCap}); serving stale cached telemetry.`,
        };
        return jsonResponse(
          stalePayload,
          200,
          {
            "X-Cache": "STALE",
            "X-Upstream-Hits-Month": String(latestHits),
            "X-Upstream-Hit-Cap": hitCapHeader,
          },
          allowOrigin,
        );
      }
      return jsonResponse(
        {
          error: "monthly_quota_exceeded",
          action: "wait_for_cooldown",
          message: err.message,
        },
        429,
        {
          "X-Upstream-Hits-Month": String(latestHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    if (cachedRecord && cacheAgeSeconds !== null) {
      const stalePayload: NormalizedTelemetry = {
        ...cachedRecord.telemetry,
        cached: true,
        cacheAgeSeconds,
        stale: true,
        warning: "Upstream Enphase fetch failed; serving stale cached telemetry.",
      };
      return jsonResponse(
        stalePayload,
        200,
        {
          "X-Cache": "STALE",
          "X-Upstream-Hits-Month": String(latestHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    return jsonResponse(
      {
        error: "upstream_error",
        action: err instanceof EnphaseApiError && err.status === 401 ? "reconnect_oauth" : undefined,
        message: "Failed to fetch Enphase telemetry.",
      },
      502,
      {
        "X-Upstream-Hits-Month": String(latestHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }
}

export function createWorkerHandler(deps: WorkerDependencies = {}): ExportedHandler<Env> {
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const url = new URL(request.url);
      const pathname = url.pathname;
      const cors = evaluateCors(request, env);

      // Handle CORS preflight strictly
      if (request.method === "OPTIONS") {
        if (!cors.allowed || !cors.allowOrigin) {
          console.warn(
            JSON.stringify({
              event: "cors_rejected",
              method: "OPTIONS",
              path: pathname,
              origin: request.headers.get("Origin") ?? null,
            }),
          );
          return jsonResponse({ error: "cors_forbidden", message: "Origin not allowed." }, 403);
        }
        const headers = new Headers();
        applyCorsHeaders(headers, cors.allowOrigin);
        headers.set("Access-Control-Max-Age", "600");
        return new Response(null, { status: 204, headers });
      }

      if (pathname === "/" && request.method === "GET") {
        return handleSetupHome(request, env);
      }

      if (pathname === "/health" && request.method === "GET") {
        return handleHealth(env, cors.allowed ? cors.allowOrigin : null);
      }

      if (pathname === "/oauth/login" && request.method === "GET") {
        return handleOAuthLoginGet(env);
      }

      if (pathname === "/oauth/login" && request.method === "POST") {
        return handleOAuthLoginPost(request, env, deps);
      }

      if (pathname === "/oauth/callback" && request.method === "GET") {
        return handleOAuthCallback(request, env, deps);
      }

      if (pathname === "/v1/diagnostics" && request.method === "GET") {
        if (!cors.allowed) {
          console.warn(
            JSON.stringify({
              event: "cors_rejected",
              method: "GET",
              path: pathname,
              origin: request.headers.get("Origin") ?? null,
            }),
          );
          return jsonResponse(
            { error: "cors_forbidden", message: "Cross-origin browser requests are not allowed." },
            403,
          );
        }
        return handleDiagnostics(request, env, deps, cors.allowOrigin);
      }

      if (pathname === "/v1/telemetry" && request.method === "GET") {
        if (!cors.allowed) {
          console.warn(
            JSON.stringify({
              event: "cors_rejected",
              method: "GET",
              path: pathname,
              origin: request.headers.get("Origin") ?? null,
            }),
          );
          return jsonResponse(
            { error: "cors_forbidden", message: "Cross-origin browser requests are not allowed." },
            403,
          );
        }
        return handleTelemetry(request, env, deps, cors.allowOrigin);
      }

      return jsonResponse({ error: "not_found", message: "Endpoint not found." }, 404);
    },
  };
}

export default createWorkerHandler();
