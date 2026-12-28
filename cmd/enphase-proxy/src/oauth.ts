import { clearLastRefreshError, setLastRefreshError } from "./quota.js";
import { assertEnphaseUrl, constantTimeEqual, ENPHASE_API_ORIGIN, randomHex } from "./security.js";
import type { EnphaseTokenResponse, Env, StoredOAuthTokens, StoredSystemInfo } from "./types.js";

const OAUTH_CONNECTION_KEY = "enphase:oauth:connection";
const OAUTH_TOKENS_KEY = "enphase:oauth:tokens";
const OAUTH_STATE_PREFIX = "enphase:oauth:state:";
const OAUTH_REFRESH_LOCK_KEY = "enphase:oauth:refresh_lock";
const SYSTEM_ID_KEY = "enphase:system_id";
const SYSTEM_INFO_KEY = "enphase:system_info";

interface StoredOAuthConnection {
  generation?: string;
  tokens: StoredOAuthTokens;
  systemInfo: StoredSystemInfo;
}

export const OAUTH_NONCE_COOKIE_NAME = "enphase_oauth_nonce";
const STATE_TTL_SECONDS = 600; // 10 minutes
const REFRESH_LOCK_TTL_SECONDS = 60; // Cloudflare KV minimum expirationTtl is 60s
export const TOKEN_REFRESH_BUFFER_MS = 5 * 60 * 1000; // 5 minutes before expiry

/** In-isolate promise deduplication so concurrent requests in the same Worker isolate share one refresh. */
let inFlightRefresh: Promise<StoredOAuthTokens> | null = null;

/** In-isolate guard ensuring concurrent callbacks in the same isolate cannot consume the same state twice. */
const inFlightOAuthStates = new Set<string>();

export class NotAuthorizedError extends Error {
  constructor() {
    super("Enphase OAuth is not authorized. Complete /oauth/login first.");
    this.name = "NotAuthorizedError";
  }
}

export interface OAuthDependencies {
  fetchFn?: typeof fetch;
  nowFn?: () => number;
  sleepFn?: (ms: number) => Promise<void>;
}

interface StoredOAuthState {
  nonce: string;
  createdAt: number;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function buildBasicAuthHeader(clientId: string, clientSecret: string): string {
  const raw = `${clientId}:${clientSecret}`;
  const bytes = new TextEncoder().encode(raw);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return `Basic ${btoa(binary)}`;
}

export function getMissingSecrets(env: Env): string[] {
  const missing: string[] = [];
  if (!env.ENPHASE_API_KEY?.trim()) missing.push("ENPHASE_API_KEY");
  if (!env.ENPHASE_CLIENT_ID?.trim()) missing.push("ENPHASE_CLIENT_ID");
  if (!env.ENPHASE_CLIENT_SECRET?.trim()) missing.push("ENPHASE_CLIENT_SECRET");
  if (!env.ENPHASE_REDIRECT_URI?.trim()) missing.push("ENPHASE_REDIRECT_URI");
  if (!env.PROXY_AUTH_TOKEN?.trim()) missing.push("PROXY_AUTH_TOKEN");
  return missing;
}

export function assertOAuthEnv(env: Env): void {
  const missing = getMissingSecrets(env).filter((name) => name !== "PROXY_AUTH_TOKEN");
  if (missing.length > 0) {
    throw new Error(`Missing required Enphase Worker secrets: ${missing.join(", ")}`);
  }
}

async function getStoredConnection(kv: KVNamespace): Promise<StoredOAuthConnection | null> {
  const conn = await kv.get<StoredOAuthConnection>(OAUTH_CONNECTION_KEY, "json");
  if (
    conn &&
    conn.tokens &&
    typeof conn.tokens.access_token === "string" &&
    typeof conn.tokens.refresh_token === "string" &&
    typeof conn.tokens.expires_at === "number" &&
    conn.systemInfo &&
    typeof conn.systemInfo.systemId === "string"
  ) {
    return conn;
  }
  return null;
}

async function getLegacyStoredTokens(kv: KVNamespace): Promise<StoredOAuthTokens | null> {
  const tokens = await kv.get<StoredOAuthTokens>(OAUTH_TOKENS_KEY, "json");
  if (
    !tokens ||
    typeof tokens.access_token !== "string" ||
    typeof tokens.refresh_token !== "string" ||
    typeof tokens.expires_at !== "number"
  ) {
    return null;
  }
  return tokens;
}

export async function getStoredTokens(kv: KVNamespace): Promise<StoredOAuthTokens | null> {
  const conn = await getStoredConnection(kv);
  if (conn) {
    return conn.tokens;
  }
  return getLegacyStoredTokens(kv);
}

/**
 * Atomically writes the complete token bundle (access_token, rotating refresh_token, expires_at)
 * under a single KV key so partial updates cannot occur. When `expectedGeneration` is supplied,
 * discards the write if a newer OAuth connection has superseded it.
 */
export async function saveStoredTokens(
  kv: KVNamespace,
  tokens: StoredOAuthTokens,
  expectedGeneration?: string | null,
): Promise<StoredOAuthTokens> {
  const existingConn = await getStoredConnection(kv);
  if (existingConn) {
    if (
      expectedGeneration !== undefined &&
      (existingConn.generation ?? null) !== expectedGeneration
    ) {
      return existingConn.tokens;
    }
    await kv.put(
      OAUTH_CONNECTION_KEY,
      JSON.stringify({
        generation: existingConn.generation,
        tokens,
        systemInfo: existingConn.systemInfo,
      }),
    );
    return tokens;
  }
  await kv.put(OAUTH_TOKENS_KEY, JSON.stringify(tokens));
  return tokens;
}

export async function getConfiguredSystemId(env: Env): Promise<string | null> {
  const override = env.ENPHASE_SYSTEM_ID?.trim();
  if (override) {
    return override;
  }
  const conn = await getStoredConnection(env.ENPHASE_KV);
  if (conn?.systemInfo.systemId?.trim()) {
    return conn.systemInfo.systemId.trim();
  }
  const stored = await env.ENPHASE_KV.get(SYSTEM_ID_KEY);
  return stored?.trim() || null;
}

export async function saveSystemId(kv: KVNamespace, systemId: string): Promise<void> {
  const existingConn = await getStoredConnection(kv);
  if (existingConn) {
    await kv.put(
      OAUTH_CONNECTION_KEY,
      JSON.stringify({
        generation: existingConn.generation,
        tokens: existingConn.tokens,
        systemInfo: { ...existingConn.systemInfo, systemId },
      }),
    );
    return;
  }
  await kv.put(SYSTEM_ID_KEY, systemId);
}

export async function getStoredSystemInfo(env: Env): Promise<StoredSystemInfo | null> {
  const override = env.ENPHASE_SYSTEM_ID?.trim();
  const conn = await getStoredConnection(env.ENPHASE_KV);
  const stored = conn?.systemInfo ?? (await env.ENPHASE_KV.get<StoredSystemInfo>(SYSTEM_INFO_KEY, "json"));
  if (override) {
    return {
      systemId: override,
      name: stored?.systemId === override ? stored.name : undefined,
      availableSystems: stored?.availableSystems,
    };
  }
  if (stored && typeof stored.systemId === "string" && stored.systemId.trim()) {
    return stored;
  }
  const fallbackId = await env.ENPHASE_KV.get(SYSTEM_ID_KEY);
  return fallbackId?.trim() ? { systemId: fallbackId.trim() } : null;
}

export async function saveSystemInfo(kv: KVNamespace, info: StoredSystemInfo): Promise<void> {
  const existingConn = await getStoredConnection(kv);
  if (existingConn) {
    await kv.put(
      OAUTH_CONNECTION_KEY,
      JSON.stringify({
        generation: existingConn.generation,
        tokens: existingConn.tokens,
        systemInfo: info,
      }),
    );
    return;
  }
  await Promise.all([
    kv.put(SYSTEM_ID_KEY, info.systemId),
    kv.put(SYSTEM_INFO_KEY, JSON.stringify(info)),
  ]);
}

/**
 * Atomically persists a validated OAuth connection (tokens + system info) under a single
 * KV key so partial commits cannot occur. Diagnostic cleanup is best-effort.
 */
export async function commitOAuthConnection(
  kv: KVNamespace,
  tokens: StoredOAuthTokens,
  systemInfo: StoredSystemInfo,
): Promise<void> {
  const connection: StoredOAuthConnection = {
    generation: randomHex(16),
    tokens,
    systemInfo,
  };
  await kv.put(OAUTH_CONNECTION_KEY, JSON.stringify(connection));
  // Ensure any subsequent requests in this isolate do not await a stale in-flight refresh.
  inFlightRefresh = null;
  await clearLastRefreshError(kv).catch(() => {});
}

/**
 * Creates a random CSRF `state` bound to a browser-session `nonce` stored in KV (10-min TTL)
 * and returns the Enphase OAuth 2.0 authorization URL + cookie nonce.
 */
export async function createAuthorizationSession(
  env: Env,
  nowMs = Date.now(),
): Promise<{ authUrl: string; nonce: string }> {
  assertOAuthEnv(env);
  const state = randomHex(32);
  const nonce = randomHex(32);
  const record: StoredOAuthState = { nonce, createdAt: nowMs };
  await env.ENPHASE_KV.put(`${OAUTH_STATE_PREFIX}${state}`, JSON.stringify(record), {
    expirationTtl: STATE_TTL_SECONDS,
  });

  const url = assertEnphaseUrl(`${ENPHASE_API_ORIGIN}/oauth/authorize`);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.ENPHASE_CLIENT_ID.trim());
  url.searchParams.set("redirect_uri", env.ENPHASE_REDIRECT_URI.trim());
  url.searchParams.set("state", state);
  return { authUrl: url.toString(), nonce };
}

/**
 * Verifies and immediately consumes a one-time OAuth `state` parameter bound to the
 * browser's `enphase_oauth_nonce` cookie. Prevents same-isolate concurrent reuse.
 */
export async function consumeOAuthState(
  kv: KVNamespace,
  state: string,
  cookieNonce: string | null,
): Promise<boolean> {
  if (!state || state.length < 16 || !cookieNonce || cookieNonce.length < 16) {
    return false;
  }
  if (inFlightOAuthStates.has(state)) {
    return false;
  }
  inFlightOAuthStates.add(state);

  try {
    const key = `${OAUTH_STATE_PREFIX}${state}`;
    const existing = await kv.get<StoredOAuthState>(key, "json");
    if (!existing || typeof existing.nonce !== "string") {
      return false;
    }
    await kv.delete(key);
    return await constantTimeEqual(cookieNonce, existing.nonce);
  } finally {
    inFlightOAuthStates.delete(state);
  }
}

async function requestEnphaseToken(
  env: Env,
  bodyParams: URLSearchParams,
  deps: OAuthDependencies = {},
): Promise<StoredOAuthTokens> {
  const fetchFn = deps.fetchFn ?? fetch;
  const nowFn = deps.nowFn ?? Date.now;

  const tokenUrl = assertEnphaseUrl(`${ENPHASE_API_ORIGIN}/oauth/token`);
  const response = await fetchFn(tokenUrl.toString(), {
    method: "POST",
    redirect: "manual",
    headers: {
      Authorization: buildBasicAuthHeader(
        env.ENPHASE_CLIENT_ID.trim(),
        env.ENPHASE_CLIENT_SECRET.trim(),
      ),
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: bodyParams.toString(),
  });

  if (response.status >= 300 && response.status < 400) {
    throw new Error(`Enphase token endpoint returned disallowed redirect (HTTP ${response.status}).`);
  }

  if (!response.ok) {
    // Never propagate raw upstream error bodies into exceptions, logs, or KV diagnostics.
    throw new Error(`Enphase token endpoint returned HTTP ${response.status}.`);
  }

  let payload: Partial<EnphaseTokenResponse>;
  try {
    payload = (await response.json()) as Partial<EnphaseTokenResponse>;
  } catch {
    // Never propagate raw JSON parser SyntaxError messages that may contain response fragments.
    throw new Error("Enphase token endpoint returned malformed JSON.");
  }
  if (
    typeof payload.access_token !== "string" ||
    typeof payload.refresh_token !== "string" ||
    typeof payload.expires_in !== "number"
  ) {
    throw new Error("Enphase token endpoint returned an incomplete token payload.");
  }

  const nowMs = nowFn();
  return {
    access_token: payload.access_token,
    refresh_token: payload.refresh_token,
    expires_at: nowMs + payload.expires_in * 1000,
    updated_at: new Date(nowMs).toISOString(),
  };
}

/**
 * Exchanges an OAuth authorization code for access + refresh tokens WITHOUT committing them
 * to KV yet, so callers can validate system discovery before publishing the connection.
 */
export async function exchangeCodeForTokens(
  env: Env,
  code: string,
  deps: OAuthDependencies = {},
): Promise<StoredOAuthTokens> {
  assertOAuthEnv(env);
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    redirect_uri: env.ENPHASE_REDIRECT_URI.trim(),
    code,
  });

  const tokens = await requestEnphaseToken(env, body, deps);
  console.log(
    JSON.stringify({
      event: "oauth_code_exchange",
      outcome: "success",
      expiresAt: new Date(tokens.expires_at).toISOString(),
    }),
  );
  return tokens;
}

export function needsTokenRefresh(tokens: StoredOAuthTokens, nowMs = Date.now()): boolean {
  return tokens.expires_at - nowMs <= TOKEN_REFRESH_BUFFER_MS;
}

async function performCoordinatedRefresh(
  env: Env,
  initialTokens: StoredOAuthTokens,
  forceRefresh: boolean,
  deps: OAuthDependencies,
): Promise<StoredOAuthTokens> {
  const nowFn = deps.nowFn ?? Date.now;
  const sleepFn = deps.sleepFn ?? defaultSleep;
  const kv = env.ENPHASE_KV;
  const ownerId = randomHex(12);

  // Check if another isolate currently holds the refresh lease.
  const existingLock = await kv.get(OAUTH_REFRESH_LOCK_KEY);
  if (existingLock && existingLock !== ownerId) {
    console.log(JSON.stringify({ event: "oauth_token_refresh", outcome: "waiting_for_lock" }));
    let lockCleared = false;
    for (let attempt = 0; attempt < 6; attempt++) {
      await sleepFn(250 * (attempt + 1));
      const latest = await getStoredTokens(kv);
      if (latest && latest.updated_at !== initialTokens.updated_at && !needsTokenRefresh(latest, nowFn())) {
        console.log(JSON.stringify({ event: "oauth_token_refresh", outcome: "reused_rotated_token" }));
        return latest;
      }
      const lockStillHeld = await kv.get(OAUTH_REFRESH_LOCK_KEY);
      if (!lockStillHeld) {
        lockCleared = true;
        break;
      }
    }
    if (!lockCleared) {
      // Do not overwrite an active 60s lease held by another isolate.
      throw new Error("Enphase token refresh is already in progress in another isolate.");
    }
  }

  // Acquire short-lived KV lease lock.
  await kv.put(OAUTH_REFRESH_LOCK_KEY, ownerId, {
    expirationTtl: REFRESH_LOCK_TTL_SECONDS,
  });

  try {
    // Read generation and tokens from one consistent snapshot: if the unified connection
    // record is absent, fall back ONLY to the legacy token key (never re-reading the unified key).
    const latestConn = await getStoredConnection(kv);
    const expectedGeneration: string | null = latestConn?.generation ?? null;
    const latest = latestConn?.tokens ?? (await getLegacyStoredTokens(kv)) ?? initialTokens;
    if (!forceRefresh && !needsTokenRefresh(latest, nowFn())) {
      return latest;
    }

    const body = new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: latest.refresh_token,
    });

    const refreshed = await requestEnphaseToken(env, body, deps);

    // Guard against a new OAuth connection committed while this refresh was in flight
    // (including when the initial refresh started from legacy/generationless credentials).
    const currentConn = await getStoredConnection(kv);
    if (currentConn && (currentConn.generation ?? null) !== expectedGeneration) {
      console.log(
        JSON.stringify({
          event: "oauth_token_refresh",
          outcome: "discarded_superseded_connection",
        }),
      );
      return currentConn.tokens;
    }

    // Atomically persist rotated refresh_token + new access_token + expires_at in one KV write.
    const persisted = await saveStoredTokens(kv, refreshed, expectedGeneration);
    await clearLastRefreshError(kv).catch(() => {});
    console.log(
      JSON.stringify({
        event: "oauth_token_refresh",
        outcome: "success",
        expiresAt: new Date(persisted.expires_at).toISOString(),
      }),
    );
    return persisted;
  } catch (err) {
    const safeMessage = err instanceof Error ? err.message : "OAuth token refresh failed.";
    await setLastRefreshError(kv, {
      at: new Date(nowFn()).toISOString(),
      message: safeMessage.slice(0, 160),
    }).catch(() => {});
    console.warn(
      JSON.stringify({
        event: "oauth_token_refresh",
        outcome: "error",
        message: safeMessage.slice(0, 160),
      }),
    );
    throw err;
  } finally {
    const currentOwner = await kv.get(OAUTH_REFRESH_LOCK_KEY);
    if (currentOwner === ownerId) {
      await kv.delete(OAUTH_REFRESH_LOCK_KEY);
    }
  }
}

/**
 * Returns a valid Enphase `access_token`, automatically refreshing it in a concurrency-safe
 * manner whenever it is within 5 minutes of expiry (or when `forceRefresh` is requested).
 */
export async function getValidAccessToken(
  env: Env,
  deps: OAuthDependencies = {},
  options: { forceRefresh?: boolean } = {},
): Promise<string> {
  const nowFn = deps.nowFn ?? Date.now;
  const forceRefresh = options.forceRefresh ?? false;
  const stored = await getStoredTokens(env.ENPHASE_KV);
  if (!stored) {
    throw new NotAuthorizedError();
  }

  if (!forceRefresh && !needsTokenRefresh(stored, nowFn())) {
    return stored.access_token;
  }

  // Coalesce concurrent refreshes inside the same Worker isolate.
  if (!inFlightRefresh) {
    const refreshPromise = performCoordinatedRefresh(env, stored, forceRefresh, deps).finally(
      () => {
        if (inFlightRefresh === refreshPromise) {
          inFlightRefresh = null;
        }
      },
    );
    inFlightRefresh = refreshPromise;
  }

  const refreshed = await inFlightRefresh;
  return refreshed.access_token;
}

/** Test-only helper to reset isolate-level refresh and state guards between test cases. */
export function _resetInFlightRefreshForTests(): void {
  inFlightRefresh = null;
  inFlightOAuthStates.clear();
}
