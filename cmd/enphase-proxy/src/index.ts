import {
  EnphaseApiError,
  fetchNormalizedTelemetry,
  fetchPrimarySystemInfo,
  MonthlyQuotaExceededError,
  UpstreamRateLimitError,
} from "./enphase.js";
import {
  consumeOAuthState,
  createAuthorizationUrl,
  exchangeCodeForTokens,
  getConfiguredSystemId,
  getMissingSecrets,
  getStoredSystemInfo,
  getStoredTokens,
  getValidAccessToken,
  needsTokenRefresh,
  saveSystemInfo,
} from "./oauth.js";
import { renderOAuthResultPage, renderSetupHomePage } from "./pages.js";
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
import { applyCorsHeaders, evaluateCors, verifyBearerAuth } from "./security.js";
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

async function handleSetupHome(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const [tokens, systemInfo] = await Promise.all([
    getStoredTokens(env.ENPHASE_KV),
    getStoredSystemInfo(env),
  ]);
  return renderSetupHomePage({
    originUrl: url.origin,
    missingSecrets: getMissingSecrets(env),
    authorized: tokens !== null,
    systemName: systemInfo?.name,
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

async function handleOAuthLogin(env: Env): Promise<Response> {
  try {
    const authUrl = await createAuthorizationUrl(env);
    return Response.redirect(authUrl, 302);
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
  const errorParam = url.searchParams.get("error");
  if (errorParam) {
    const desc = url.searchParams.get("error_description") ?? errorParam;
    console.warn(JSON.stringify({ event: "oauth_callback", outcome: "declined", error: errorParam }));
    return renderOAuthResultPage({
      title: "Enphase Authorization Declined",
      message: desc,
      success: false,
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
    });
  }

  const stateValid = await consumeOAuthState(env.ENPHASE_KV, state);
  if (!stateValid) {
    console.warn(JSON.stringify({ event: "oauth_callback", outcome: "invalid_state" }));
    return renderOAuthResultPage({
      title: "Invalid or Expired State",
      message:
        "The OAuth state token was missing, expired, or already used. Please restart from /oauth/login.",
      success: false,
    });
  }

  try {
    const tokens = await exchangeCodeForTokens(env, code, deps);

    const overrideId = env.ENPHASE_SYSTEM_ID?.trim() || null;
    let systemInfo: StoredSystemInfo;
    if (overrideId) {
      systemInfo = { systemId: overrideId };
    } else {
      systemInfo = await fetchPrimarySystemInfo(env, tokens.access_token, deps);
    }
    await saveSystemInfo(env.ENPHASE_KV, systemInfo);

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
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : "OAuth token exchange failed.";
    console.warn(
      JSON.stringify({
        event: "oauth_callback",
        outcome: "error",
        message: msg.slice(0, 200),
      }),
    );
    return renderOAuthResultPage({
      title: "Authorization Failed",
      message: msg,
      success: false,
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
    noConsumptionCt,
    hitsUsedMonth,
    forceRefreshesUsedThisHour,
    upstreamCooldown,
    cachedRecord,
    lastUpstream,
    lastRefreshError,
  ] = await Promise.all([
    getStoredTokens(env.ENPHASE_KV),
    getStoredSystemInfo(env),
    hasNoConsumptionCtFlag(env.ENPHASE_KV),
    getMonthlyHits(env.ENPHASE_KV, nowMs),
    getForceRefreshesUsedThisHour(env.ENPHASE_KV, nowMs),
    getUpstreamCooldown(env.ENPHASE_KV, nowMs),
    getCachedTelemetry(env.ENPHASE_KV),
    getLastUpstreamRecord(env.ENPHASE_KV),
    getLastRefreshError(env.ENPHASE_KV),
  ]);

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

  const [cachedRecord, currentMonthlyHits, upstreamCooldown] = await Promise.all([
    getCachedTelemetry(env.ENPHASE_KV),
    getMonthlyHits(env.ENPHASE_KV, nowMs),
    getUpstreamCooldown(env.ENPHASE_KV, nowMs),
  ]);

  const cacheAgeSeconds = cachedRecord
    ? Math.max(0, Math.floor((nowMs - cachedRecord.fetchedAtMs) / 1000))
    : null;

  // Serve fresh cache when available and not forcing a refresh
  if (cachedRecord && cacheAgeSeconds !== null && !forceRefresh && cacheAgeSeconds < cacheTtlSeconds) {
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

  // Enforce strict per-hour rate limit on ?force=true
  if (forceRefresh) {
    const forceDecision = await consumeForceRefreshQuota(env.ENPHASE_KV, env, nowMs);
    if (!forceDecision.allowed) {
      return jsonResponse(
        {
          error: "force_refresh_rate_limited",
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

  // Respect active upstream 429 cooldown before calling Enphase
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

  // Check monthly upstream hit cap (when enabled: monthlyHitCap > 0) before attempting any upstream calls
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

  const systemId = await getConfiguredSystemId(env);
  if (!systemId) {
    return jsonResponse(
      {
        error: "not_configured",
        action: "reconnect_oauth",
        message: "Enphase system_id is not configured. Complete /oauth/login first.",
      },
      503,
      {
        "X-Upstream-Hits-Month": String(currentMonthlyHits),
        "X-Upstream-Hit-Cap": hitCapHeader,
      },
      allowOrigin,
    );
  }

  try {
    const accessToken = await getValidAccessToken(env, deps);
    const { telemetry, hitsUsed } = await fetchNormalizedTelemetry(env, systemId, accessToken, deps);

    await setCachedTelemetry(env.ENPHASE_KV, {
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
        { error: "monthly_quota_exceeded", message: err.message },
        429,
        {
          "X-Upstream-Hits-Month": String(latestHits),
          "X-Upstream-Hit-Cap": hitCapHeader,
        },
        allowOrigin,
      );
    }

    // If we have cached telemetry and upstream failed transiently, degrade gracefully to stale cache
    if (cachedRecord && cacheAgeSeconds !== null) {
      const reason = err instanceof Error ? err.message : "Upstream Enphase request failed.";
      const stalePayload: NormalizedTelemetry = {
        ...cachedRecord.telemetry,
        cached: true,
        cacheAgeSeconds,
        stale: true,
        warning: `Upstream Enphase fetch failed; serving stale cached telemetry. (${reason})`,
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

    const status =
      err instanceof EnphaseApiError && err.status === 429
        ? 429
        : 502;
    return jsonResponse(
      {
        error: "upstream_error",
        message: err instanceof Error ? err.message : "Failed to fetch Enphase telemetry.",
      },
      status,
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
        return handleOAuthLogin(env);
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
