import { beforeEach, describe, expect, it, vi } from "vitest";
import { extractLatestWatts, redactSystemIdPath } from "../src/enphase.js";
import { createWorkerHandler } from "../src/index.js";
import {
  _resetInFlightRefreshForTests,
  commitOAuthConnection,
  getConfiguredSystemId,
  getStoredTokens,
  getValidAccessToken,
  OAUTH_NONCE_COOKIE_NAME,
  saveStoredTokens,
  saveSystemId,
} from "../src/oauth.js";
import { getMonthlyHitsKey } from "../src/quota.js";
import { assertEnphaseUrl, constantTimeEqual } from "../src/security.js";
import type { DiagnosticsResponse, Env, NormalizedTelemetry } from "../src/types.js";

/**
 * In-memory Cloudflare KVNamespace mock that optionally enforces Cloudflare KV's
 * 1 write/second per-key rate limit so tests catch same-key write-burst regressions.
 */
class MemoryKV {
  store = new Map<string, { value: string; expirationTtl?: number }>();
  lastWriteAt = new Map<string, number>();
  writeCount = 0;
  enforceOneWritePerSecond = false;
  nowFn: () => number;

  constructor(nowFn: () => number = Date.now) {
    this.nowFn = nowFn;
  }

  async get(key: string, type?: "text" | "json"): Promise<unknown> {
    const entry = this.store.get(key);
    if (!entry) return null;
    if (type === "json") {
      return JSON.parse(entry.value) as unknown;
    }
    return entry.value;
  }

  async put(
    key: string,
    value: string,
    options?: { expirationTtl?: number },
  ): Promise<void> {
    const now = this.nowFn();
    if (this.enforceOneWritePerSecond) {
      const prev = this.lastWriteAt.get(key);
      if (prev !== undefined && now - prev < 1000) {
        throw new Error(`KV PUT rate limit exceeded for key ${key} (1 write/sec)`);
      }
    }
    this.lastWriteAt.set(key, now);
    this.writeCount += 1;
    this.store.set(key, { value, expirationTtl: options?.expirationTtl });
  }

  async delete(key: string): Promise<void> {
    this.store.delete(key);
  }
}

function makeEnv(kv: MemoryKV, overrides: Partial<Env> = {}): Env {
  return {
    ENPHASE_KV: kv as unknown as KVNamespace,
    ENPHASE_API_KEY: "test-api-key",
    ENPHASE_CLIENT_ID: "test-client-id",
    ENPHASE_CLIENT_SECRET: "test-client-secret",
    ENPHASE_REDIRECT_URI: "https://proxy.example.workers.dev/oauth/callback",
    PROXY_AUTH_TOKEN: "super-secret-proxy-token-123456",
    CACHE_TTL_SECONDS: "1800",
    MONTHLY_HIT_CAP: "900",
    FORCE_REFRESH_LIMIT_PER_HOUR: "4",
    ALLOWED_ORIGINS: "",
    ...overrides,
  };
}

function extractCookiePair(setCookieHeader: string | null): string {
  expect(setCookieHeader).toBeTruthy();
  return setCookieHeader!.split(";")[0]!;
}

async function startAuthorizedOAuthFlow(
  handler: ExportedHandler<Env>,
  env: Env,
): Promise<{ state: string; cookieHeader: string; location: URL }> {
  const loginRes = await handler.fetch!(
    new Request("https://proxy.example.workers.dev/oauth/login", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token: env.PROXY_AUTH_TOKEN }).toString(),
    }),
    env,
    {} as ExecutionContext,
  );
  expect(loginRes.status).toBe(303);
  const location = new URL(loginRes.headers.get("Location")!);
  const state = location.searchParams.get("state")!;
  const cookieHeader = extractCookiePair(loginRes.headers.get("Set-Cookie"));
  return { state, cookieHeader, location };
}

describe("security and parsing helpers", () => {
  it("enforces strict outbound origin allowlist to api.enphaseenergy.com", () => {
    expect(assertEnphaseUrl("https://api.enphaseenergy.com/api/v4/systems").origin).toBe(
      "https://api.enphaseenergy.com",
    );
    expect(() => assertEnphaseUrl("https://evil.example.com/api/v4/systems")).toThrow(
      /disallowed origin/i,
    );
    expect(() => assertEnphaseUrl("http://api.enphaseenergy.com/api/v4/systems")).toThrow(
      /disallowed origin/i,
    );
  });

  it("compares strings in constant time regardless of length", async () => {
    expect(await constantTimeEqual("abc123", "abc123")).toBe(true);
    expect(await constantTimeEqual("abc123", "abc124")).toBe(false);
    expect(await constantTimeEqual("short", "much-longer-secret")).toBe(false);
  });

  it("redacts system_id from logged/diagnostic API paths", () => {
    expect(redactSystemIdPath("/api/v4/systems/123456/summary")).toBe(
      "/api/v4/systems/{system_id}/summary",
    );
    expect(redactSystemIdPath("/api/v4/systems")).toBe("/api/v4/systems");
  });

  it("extractLatestWatts defaults to 900s across gateway reporting gaps", () => {
    // 2-hour reporting gap (7200s) should NOT divide 450 Wh by 2 hours (225 W); it stays 1800 W
    expect(
      extractLatestWatts([
        { end_at: 1700000000, enwh: 400 },
        { end_at: 1700007200, enwh: 450 },
      ]),
    ).toBe(1800);

    // Valid 5-minute interval (300s): 150 Wh in 300s = 1800 W
    expect(
      extractLatestWatts([
        { end_at: 1700000000, enwh: 100 },
        { end_at: 1700000300, enwh: 150 },
      ]),
    ).toBe(1800);
  });
});

describe("enphase-grid-squirrel-proxy worker", () => {
  let kv: MemoryKV;
  let nowMs: number;

  beforeEach(() => {
    nowMs = Date.parse("2026-12-28T16:00:00.000Z");
    kv = new MemoryKV(() => nowMs);
    _resetInFlightRefreshForTests();
  });

  it("returns unauthenticated /health status without leaking secrets", async () => {
    const env = makeEnv(kv);
    const handler = createWorkerHandler({ nowFn: () => nowMs });

    const res1 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/health"),
      env,
      {} as ExecutionContext,
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("X-Proxy-Version")).toBe("1.0.0");
    expect(await res1.json()).toEqual({
      status: "ok",
      version: "1.0.0",
      authorized: false,
      systemIdConfigured: false,
    });

    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "tok",
      refresh_token: "ref",
      expires_at: nowMs + 3_600_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "123456");

    const res2 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/health"),
      env,
      {} as ExecutionContext,
    );
    const bodyText = await res2.text();
    expect(JSON.parse(bodyText)).toEqual({
      status: "ok",
      version: "1.0.0",
      authorized: true,
      systemIdConfigured: true,
    });
    expect(bodyText).not.toContain("tok");
    expect(bodyText).not.toContain("123456");
  });

  it("rejects unauthorized /v1/telemetry requests and enforces strict CORS", async () => {
    const env = makeEnv(kv);
    const handler = createWorkerHandler({ nowFn: () => nowMs });

    const unauth = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry"),
      env,
      {} as ExecutionContext,
    );
    expect(unauth.status).toBe(401);

    const wrong = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(wrong.status).toBe(401);

    const deniedCors = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        headers: {
          Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}`,
          Origin: "https://untrusted.example.com",
        },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(deniedCors.status).toBe(403);
    expect(deniedCors.headers.get("Access-Control-Allow-Origin")).toBeNull();

    const deniedPreflight = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        method: "OPTIONS",
        headers: { Origin: "https://app.example.com" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(deniedPreflight.status).toBe(403);

    const corsEnv = makeEnv(kv, {
      ALLOWED_ORIGINS: "https://app.example.com, https://other.example.com",
    });
    const allowedPreflight = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        method: "OPTIONS",
        headers: { Origin: "https://app.example.com" },
      }),
      corsEnv,
      {} as ExecutionContext,
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe(
      "https://app.example.com",
    );
  });

  it("protects /oauth/login and /oauth/callback against unauthenticated takeover, CSRF, and concurrent replay", async () => {
    let tokenExchanges = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      expect(init?.redirect).toBe("manual");
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        tokenExchanges += 1;
        expect(init?.method).toBe("POST");
        const expectedBasic = `Basic ${btoa("test-client-id:test-client-secret")}`;
        expect((init?.headers as Record<string, string>)?.Authorization).toBe(expectedBasic);
        return new Response(
          JSON.stringify({
            access_token: "initial-access-token",
            refresh_token: "initial-refresh-token",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.enphaseenergy.com/api/v4/systems?key=test-api-key")) {
        return new Response(
          JSON.stringify({
            systems: [{ system_id: 987654, name: "Owner Home", status: "normal" }],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    const env = makeEnv(kv);
    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    // 1. GET /oauth/login renders owner form with ZERO KV writes
    const getLogin = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/oauth/login"),
      env,
      {} as ExecutionContext,
    );
    expect(getLogin.status).toBe(200);
    expect(kv.writeCount).toBe(0);

    // 2. Unauthenticated POST /oauth/login is rejected with 401 and ZERO KV writes
    const badPost = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/oauth/login", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: "token=wrong-token",
      }),
      env,
      {} as ExecutionContext,
    );
    expect(badPost.status).toBe(401);
    expect(kv.writeCount).toBe(0);

    // 3. Valid owner POST /oauth/login sets HttpOnly cookie and redirects to Enphase
    const { state, cookieHeader, location } = await startAuthorizedOAuthFlow(handler, env);
    expect(location.origin).toBe("https://api.enphaseenergy.com");
    expect(location.pathname).toBe("/oauth/authorize");
    expect(cookieHeader.startsWith(`${OAUTH_NONCE_COOKIE_NAME}=`)).toBe(true);
    expect(kv.store.get(`enphase:oauth:state:${state}`)?.expirationTtl).toBe(600);

    // 4. Callback without cookie is rejected (OAuth Login CSRF blocked)
    const noCookieCb = await handler.fetch!(
      new Request(`https://proxy.example.workers.dev/oauth/callback?code=auth-code-1&state=${state}`),
      env,
      {} as ExecutionContext,
    );
    expect(noCookieCb.status).toBe(400);
    expect(tokenExchanges).toBe(0);

    // 5. Re-initiate and submit two CONCURRENT callbacks with the same state+cookie -> only 1 succeeds
    const flow2 = await startAuthorizedOAuthFlow(handler, env);
    const [cb1, cb2] = await Promise.all([
      handler.fetch!(
        new Request(
          `https://proxy.example.workers.dev/oauth/callback?code=auth-code-2&state=${flow2.state}`,
          { headers: { Cookie: flow2.cookieHeader } },
        ),
        env,
        {} as ExecutionContext,
      ),
      handler.fetch!(
        new Request(
          `https://proxy.example.workers.dev/oauth/callback?code=auth-code-2&state=${flow2.state}`,
          { headers: { Cookie: flow2.cookieHeader } },
        ),
        env,
        {} as ExecutionContext,
      ),
    ]);
    const statuses = [cb1.status, cb2.status].sort();
    expect(statuses).toEqual([200, 400]);
    expect(tokenExchanges).toBe(1);

    const stored = await getStoredTokens(env.ENPHASE_KV);
    expect(stored?.access_token).toBe("initial-access-token");
    expect(await getConfiguredSystemId(env)).toBe("987654");
  });

  it("preserves prior working connection when system discovery fails during OAuth callback", async () => {
    const env = makeEnv(kv);
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "existing-good-access",
      refresh_token: "existing-good-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "111111");

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        return new Response(
          JSON.stringify({
            access_token: "new-uncommitted-access",
            refresh_token: "new-uncommitted-refresh",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.enphaseenergy.com/api/v4/systems")) {
        return new Response("CANARY_SECRET_BODY", { status: 500 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const { state, cookieHeader } = await startAuthorizedOAuthFlow(handler, env);
    const cbRes = await handler.fetch!(
      new Request(`https://proxy.example.workers.dev/oauth/callback?code=new-code&state=${state}`, {
        headers: { Cookie: cookieHeader },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(cbRes.status).toBe(400);
    const html = await cbRes.text();
    // Upstream raw error body canary must never leak into callback HTML
    expect(html).not.toContain("CANARY_SECRET_BODY");

    // Existing tokens & system_id must remain untouched
    const stored = await getStoredTokens(env.ENPHASE_KV);
    expect(stored?.access_token).toBe("existing-good-access");
    expect(await env.ENPHASE_KV.get("enphase:system_id")).toBe("111111");
  });

  it("blocks upstream 3xx redirects on both OAuth token and Enphase API calls", async () => {
    const env = makeEnv(kv);
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { Location: "https://evil.example.com/steal" },
      });
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const res = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        headers: { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("truly coalesces concurrent token refreshes and cold telemetry fetches under a deferred promise with 1 write/sec KV limit", async () => {
    kv.enforceOneWritePerSecond = true;
    const env = makeEnv(kv);
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "expiring-access",
        refresh_token: "old-refresh",
        expires_at: nowMs + 2 * 60 * 1000,
        updated_at: new Date(nowMs - 3_600_000).toISOString(),
      },
      { systemId: "555555", name: "Test Home" },
    );
    // Advance clock past initial seed write so subsequent runtime writes are tested under 1 write/sec
    nowMs += 2000;

    let releaseRefresh!: () => void;
    const refreshGate = new Promise<void>((resolve) => {
      releaseRefresh = resolve;
    });

    let refreshCalls = 0;
    let summaryCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        refreshCalls += 1;
        await refreshGate;
        return new Response(
          JSON.stringify({
            access_token: "rotated-access",
            refresh_token: "rotated-refresh",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/summary")) {
        summaryCalls += 1;
        return new Response(
          JSON.stringify({
            current_power: 3200,
            energy_today: 14500,
            energy_lifetime: 9800000,
            last_report_at: Math.floor(nowMs / 1000),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/telemetry/consumption_meter")) {
        return new Response(
          JSON.stringify({
            intervals: [
              { end_at: 1700000000, enwh: 400 },
              { end_at: 1700000900, enwh: 450 },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
      sleepFn: async () => {},
    });

    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };
    const p1 = handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    const p2 = handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );

    // Let both requests pass auth & cache miss and enter the coalesced fetch
    await new Promise((r) => setTimeout(r, 15));
    releaseRefresh();

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(refreshCalls).toBe(1);
    expect(summaryCalls).toBe(1);

    const updated = await getStoredTokens(env.ENPHASE_KV);
    expect(updated?.access_token).toBe("rotated-access");
    expect(updated?.refresh_token).toBe("rotated-refresh");
  });

  it("respects KV 1 write/sec per key during multi-call telemetry fetches, handles midnight empty intervals, and preserves nulls", async () => {
    kv.enforceOneWritePerSecond = true;
    const env = makeEnv(kv);
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    let consumptionCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/summary")) {
        // Missing energy_lifetime should stay null (not fake 0)
        return new Response(
          JSON.stringify({
            current_power: 4100,
            energy_today: 18200,
            last_report_at: Math.floor(nowMs / 1000),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/telemetry/consumption_meter")) {
        consumptionCalls += 1;
        if (consumptionCalls === 1) {
          // Simulate local midnight empty intervals -> should NOT set 24h no-CT flag
          return new Response(JSON.stringify({ intervals: [] }), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          });
        }
        return new Response(
          JSON.stringify({ intervals: [{ end_at: 1700000900, enwh: 300 }] }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });
    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };

    // 1. Cold fetch succeeds despite enforceOneWritePerSecond=true (summary + consumption_meter batched into 1 counter write)
    const res1 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(res1.status).toBe(200);
    expect(res1.headers.get("X-Upstream-Hits-Month")).toBe("2");
    const body1 = (await res1.json()) as NormalizedTelemetry;
    expect(body1.productionWatts).toBe(4100);
    expect(body1.consumptionWatts).toBeNull();
    expect(body1.lifetimeWh).toBeNull();

    // 2. After cache expires, consumption_meter IS called again (midnight empty list did not disable it)
    nowMs += 1_900_000;
    const res2 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(res2.status).toBe(200);
    const body2 = (await res2.json()) as NormalizedTelemetry;
    expect(body2.consumptionWatts).toBe(1200); // 300 Wh / 0.25h = 1200 W
    expect(consumptionCalls).toBe(2);
  });

  it("scopes cache and no-CT flags per system_id so switching ENPHASE_SYSTEM_ID never serves another system's data", async () => {
    const envA = makeEnv(kv, { ENPHASE_SYSTEM_ID: "111111" });
    await saveStoredTokens(envA.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });

    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/111111/summary")) {
        return new Response(JSON.stringify({ current_power: 1000, energy_today: 5000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/111111/telemetry/consumption_meter")) {
        return new Response("Not Found", { status: 404 });
      }
      if (url.includes("/222222/summary")) {
        return new Response(JSON.stringify({ current_power: 5500, energy_today: 22000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/222222/telemetry/consumption_meter")) {
        return new Response(JSON.stringify({ intervals: [{ end_at: 1700000900, enwh: 500 }] }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });
    const authHeaders = { Authorization: `Bearer ${envA.PROXY_AUTH_TOKEN}` };

    const resA = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      envA,
      {} as ExecutionContext,
    );
    const bodyA = (await resA.json()) as NormalizedTelemetry;
    expect(bodyA.productionWatts).toBe(1000);
    expect(bodyA.consumptionWatts).toBeNull();

    // Switch to system 222222 immediately (while system 111111 cache is still fresh)
    const envB = makeEnv(kv, { ENPHASE_SYSTEM_ID: "222222" });
    const resB = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      envB,
      {} as ExecutionContext,
    );
    expect(resB.headers.get("X-Cache")).toBe("MISS");
    const bodyB = (await resB.json()) as NormalizedTelemetry;
    expect(bodyB.productionWatts).toBe(5500);
    expect(bodyB.consumptionWatts).toBe(2000);
  });

  it("retries once with forced refresh on upstream 401 and returns 503 when ENPHASE_SYSTEM_ID is pinned before OAuth", async () => {
    const env = makeEnv(kv, { ENPHASE_SYSTEM_ID: "777777" });
    const handlerNoAuth = createWorkerHandler({ nowFn: () => nowMs });
    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };

    // Pinned system ID with no OAuth tokens -> 503 not_configured (not 502)
    const unconfigured = await handlerNoAuth.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(unconfigured.status).toBe(503);
    expect((await unconfigured.json()) as { error: string; action: string }).toMatchObject({
      error: "not_configured",
      action: "reconnect_oauth",
    });

    // Now seed valid-looking token that Enphase rejects with 401 -> single forced refresh + retry succeeds under 1 write/sec KV limit
    kv.enforceOneWritePerSecond = true;
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "revoked-early-access",
        refresh_token: "valid-refresh",
        expires_at: nowMs + 86_400_000,
        updated_at: new Date(nowMs).toISOString(),
      },
      { systemId: "777777" },
    );
    nowMs += 2000;

    let summaryAttempts = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        return new Response(
          JSON.stringify({
            access_token: "fresh-after-401-access",
            refresh_token: "fresh-after-401-refresh",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/summary")) {
        summaryAttempts += 1;
        const auth = (init?.headers as Record<string, string>)?.Authorization;
        if (auth === "Bearer revoked-early-access") {
          return new Response("Unauthorized", { status: 401 });
        }
        return new Response(JSON.stringify({ current_power: 2800, energy_today: 11000 }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      if (url.includes("/consumption_meter")) {
        return new Response("Not Found", { status: 404 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });
    const res = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("X-Upstream-Hits-Month")).toBe("3");
    expect(summaryAttempts).toBe(2);
    expect(((await res.json()) as NormalizedTelemetry).productionWatts).toBe(2800);
  });

  it("sanitizes malformed JSON 200 responses and keeps OAuth connection persistence atomic on KV failure", async () => {
    const env = makeEnv(kv);
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "working-access",
        refresh_token: "working-refresh",
        expires_at: nowMs + 86_400_000,
        updated_at: new Date(nowMs).toISOString(),
      },
      { systemId: "111111", name: "Original Home" },
    );

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // 1. Malformed HTTP 200 JSON from token endpoint containing a sentinel must not leak anywhere
    const malformedFetch = vi.fn(async () => {
      return new Response("CANARY_MALFORMED_JSON_SECRET{{{", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    const handlerMalformed = createWorkerHandler({
      fetchFn: malformedFetch as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const flow1 = await startAuthorizedOAuthFlow(handlerMalformed, env);
    const malformedCb = await handlerMalformed.fetch!(
      new Request(
        `https://proxy.example.workers.dev/oauth/callback?code=bad-json&state=${flow1.state}`,
        { headers: { Cookie: flow1.cookieHeader } },
      ),
      env,
      {} as ExecutionContext,
    );
    expect(malformedCb.status).toBe(400);
    const malformedHtml = await malformedCb.text();
    expect(malformedHtml).not.toContain("CANARY_MALFORMED_JSON_SECRET");
    const warnOutput = warnSpy.mock.calls.map((c) => String(c[0])).join("\n");
    expect(warnOutput).not.toContain("CANARY_MALFORMED_JSON_SECRET");

    // 2. Injected KV write failure during OAuth connection commit leaves existing connection intact
    const okFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        return new Response(
          JSON.stringify({
            access_token: "new-access",
            refresh_token: "new-refresh",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({ systems: [{ system_id: 222222, name: "New Home", status: "normal" }] }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });
    const handlerPersistFail = createWorkerHandler({
      fetchFn: okFetch as unknown as typeof fetch,
      nowFn: () => nowMs,
    });
    const flow2 = await startAuthorizedOAuthFlow(handlerPersistFail, env);

    const origPut = kv.put.bind(kv);
    kv.put = async (key, value, options) => {
      if (key === "enphase:oauth:connection") {
        throw new Error("Simulated KV outage");
      }
      return origPut(key, value, options);
    };

    const failCb = await handlerPersistFail.fetch!(
      new Request(
        `https://proxy.example.workers.dev/oauth/callback?code=ok-code&state=${flow2.state}`,
        { headers: { Cookie: flow2.cookieHeader } },
      ),
      env,
      {} as ExecutionContext,
    );
    kv.put = origPut;
    expect(failCb.status).toBe(400);

    // Existing working connection must be completely untouched
    expect((await getStoredTokens(env.ENPHASE_KV))?.access_token).toBe("working-access");
    expect(await getConfiguredSystemId(env)).toBe("111111");

    warnSpy.mockRestore();
  });

  it("discards a delayed token refresh if a new OAuth connection was committed in the meantime", async () => {
    const env = makeEnv(kv);
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "acct-A-expiring",
        refresh_token: "acct-A-refresh",
        expires_at: nowMs + 60_000, // within 5-minute refresh buffer
        updated_at: new Date(nowMs - 3_600_000).toISOString(),
      },
      { systemId: "111111", name: "Account A Home" },
    );

    let releaseRefreshA!: () => void;
    const refreshAGate = new Promise<void>((resolve) => {
      releaseRefreshA = resolve;
    });

    const fetchMock = vi.fn(async () => {
      await refreshAGate;
      return new Response(
        JSON.stringify({
          access_token: "acct-A2-rotated",
          refresh_token: "acct-A2-refresh",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    // 1. Start Account A's refresh (paused in flight)
    const refreshAPromise = getValidAccessToken(env, {
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
      sleepFn: async () => {},
    });

    await new Promise((r) => setTimeout(r, 10));

    // 2. While Account A's refresh is in flight, owner connects Account B
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "acct-B-fresh",
        refresh_token: "acct-B-refresh",
        expires_at: nowMs + 86_400_000,
        updated_at: new Date(nowMs).toISOString(),
      },
      { systemId: "222222", name: "Account B Home" },
    );

    // 3. Account A's delayed refresh completes — must be discarded and NOT corrupt Account B
    releaseRefreshA();
    const returnedToken = await refreshAPromise;
    expect(returnedToken).toBe("acct-B-fresh");

    const storedTokens = await getStoredTokens(env.ENPHASE_KV);
    expect(storedTokens?.access_token).toBe("acct-B-fresh");
    expect(storedTokens?.refresh_token).toBe("acct-B-refresh");
    expect(await getConfiguredSystemId(env)).toBe("222222");
  });

  it("discards a delayed refresh started from legacy/generationless credentials if a new connection is committed", async () => {
    const env = makeEnv(kv);
    // Seed legacy credentials (no enphase:oauth:connection record, no generation)
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "legacy-A-expiring",
      refresh_token: "legacy-A-refresh",
      expires_at: nowMs + 60_000,
      updated_at: new Date(nowMs - 3_600_000).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "111111");

    let releaseLegacyRefresh!: () => void;
    const legacyGate = new Promise<void>((resolve) => {
      releaseLegacyRefresh = resolve;
    });

    const fetchMock = vi.fn(async () => {
      await legacyGate;
      return new Response(
        JSON.stringify({
          access_token: "legacy-A2-rotated",
          refresh_token: "legacy-A2-refresh",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const legacyPromise = getValidAccessToken(env, {
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
      sleepFn: async () => {},
    });
    await new Promise((r) => setTimeout(r, 10));

    // Commit Account B with a real generation ID while legacy refresh is in flight
    await commitOAuthConnection(
      env.ENPHASE_KV,
      {
        access_token: "acct-B-fresh",
        refresh_token: "acct-B-refresh",
        expires_at: nowMs + 86_400_000,
        updated_at: new Date(nowMs).toISOString(),
      },
      { systemId: "222222", name: "Account B Home" },
    );

    releaseLegacyRefresh();
    const returned = await legacyPromise;
    expect(returned).toBe("acct-B-fresh");
    expect((await getStoredTokens(env.ENPHASE_KV))?.access_token).toBe("acct-B-fresh");
    expect(await getConfiguredSystemId(env)).toBe("222222");
  });

  it("never rotates Account B's refresh token when B commits between connection lookup and legacy fallback", async () => {
    const env = makeEnv(kv);
    // Start with legacy credentials only (no unified enphase:oauth:connection key)
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "legacy-A-access",
      refresh_token: "legacy-A-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs - 3_600_000).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "111111");

    // Interleave Account B's commit right after performCoordinatedRefresh reads a missing connection
    const origGet = kv.get.bind(kv);
    let injectedB = false;
    let connectionReads = 0;
    kv.get = async (key: string, type?: "text" | "json") => {
      const result = await origGet(key, type);
      if (key === "enphase:oauth:connection" && result === null) {
        connectionReads += 1;
        // 1st null read is getStoredTokens() in getValidAccessToken; 2nd is inside performCoordinatedRefresh
        if (connectionReads === 2 && !injectedB) {
          injectedB = true;
          await commitOAuthConnection(
            env.ENPHASE_KV,
            {
              access_token: "acct-B-access",
              refresh_token: "acct-B-refresh",
              expires_at: nowMs + 86_400_000,
              updated_at: new Date(nowMs).toISOString(),
            },
            { systemId: "222222", name: "Account B Home" },
          );
        }
      }
      return result;
    };

    const usedRefreshTokens: string[] = [];
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = new URLSearchParams(String(init?.body ?? ""));
      usedRefreshTokens.push(body.get("refresh_token") ?? "");
      return new Response(
        JSON.stringify({
          access_token: "rotated-from-legacy",
          refresh_token: "rotated-legacy-refresh",
          expires_in: 86400,
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    });

    const returned = await getValidAccessToken(
      env,
      { fetchFn: fetchMock as unknown as typeof fetch, nowFn: () => nowMs, sleepFn: async () => {} },
      { forceRefresh: true },
    );
    kv.get = origGet;

    // Must have refreshed legacy-A-refresh (NEVER acct-B-refresh!), then discarded and returned acct-B-access
    expect(usedRefreshTokens).toEqual(["legacy-A-refresh"]);
    expect(returned).toBe("acct-B-access");
    expect((await getStoredTokens(env.ENPHASE_KV))?.refresh_token).toBe("acct-B-refresh");
    expect(await getConfiguredSystemId(env)).toBe("222222");
  });

  it("supports MONTHLY_HIT_CAP=0, reactive 429 cooldown without burning ?force=true quota, and safe header logging", async () => {
    const env = makeEnv(kv, { MONTHLY_HIT_CAP: "0", RATE_LIMIT_COOLDOWN_SECONDS: "3600" });
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    await env.ENPHASE_KV.put(
      "telemetry:latest:777777",
      JSON.stringify({
        fetchedAtMs: nowMs - 7_200_000,
        telemetry: {
          timestamp: new Date(nowMs - 7_200_000).toISOString(),
          productionWatts: 3000,
          consumptionWatts: 1200,
          energyTodayWh: 10000,
          lifetimeWh: 6000000,
        },
      }),
    );
    await env.ENPHASE_KV.put(getMonthlyHitsKey(nowMs), "1050");

    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const fetchMock = vi.fn(async () => {
      return new Response("CANARY_429_BODY", {
        status: 429,
        headers: {
          "Retry-After": "120",
          "X-RateLimit-Remaining": "0",
          "X-Enphase-Internal-Secret": "should-never-log",
          "Set-Cookie": "secret-cookie=should-never-log",
        },
      });
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };

    const firstRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("X-Cache")).toBe("STALE");
    expect(firstRes.headers.get("Retry-After")).toBe("120");
    expect(firstRes.headers.get("X-Upstream-Hit-Cap")).toBe("unlimited");

    const logged = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(logged).toContain("enphase_upstream_response");
    expect(logged).toContain("/api/v4/systems/{system_id}/summary");
    expect(logged).toContain("x-ratelimit-remaining");
    expect(logged).not.toContain("777777");
    expect(logged).not.toContain("test-api-key");
    expect(logged).not.toContain("should-never-log");
    expect(logged).not.toContain("CANARY_429_BODY");

    // Calling ?force=true during active 429 cooldown must NOT consume force-refresh quota
    nowMs += 30_000;
    const forceDuringCooldown = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry?force=true", {
        headers: authHeaders,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(forceDuringCooldown.status).toBe(200);
    expect(forceDuringCooldown.headers.get("X-Cache")).toBe("STALE");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const diagRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/diagnostics", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    const diagText = await diagRes.text();
    expect(diagText).not.toContain("777777");
    expect(diagText).not.toContain("should-never-log");
    const diag = JSON.parse(diagText) as DiagnosticsResponse;
    expect(diag.quota.forceRefreshesUsedThisHour).toBe(0);
    expect(diag.lastUpstream?.path).toBe("/api/v4/systems/{system_id}/summary");

    warnSpy.mockRestore();
  });

  it("renders guided setup checklist at GET / without leaking PII (systemName) or secret names", async () => {
    const incompleteEnv = makeEnv(kv, { ENPHASE_CLIENT_SECRET: "" });
    const handler = createWorkerHandler({ nowFn: () => nowMs });

    const incompleteRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/"),
      incompleteEnv,
      {} as ExecutionContext,
    );
    expect(incompleteRes.status).toBe(200);
    const incompleteHtml = await incompleteRes.text();
    expect(incompleteHtml).toContain("Setup In Progress");
    expect(incompleteHtml).not.toContain("ENPHASE_CLIENT_SECRET");
    expect(incompleteHtml).not.toContain("test-api-key");

    const readyEnv = makeEnv(kv);
    await saveStoredTokens(readyEnv.ENPHASE_KV, {
      access_token: "tok",
      refresh_token: "ref",
      expires_at: nowMs + 3_600_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(readyEnv.ENPHASE_KV, "987654");
    await readyEnv.ENPHASE_KV.put(
      "enphase:system_info",
      JSON.stringify({ systemId: "987654", name: "Smith Residence 123 Oak St" }),
    );

    const readyRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/"),
      readyEnv,
      {} as ExecutionContext,
    );
    const readyHtml = await readyRes.text();
    expect(readyHtml).toContain("Ready for Grid Squirrel");
    // Must NEVER expose system name (PII) or system_id on unauthenticated GET /
    expect(readyHtml).not.toContain("Smith Residence");
    expect(readyHtml).not.toContain("987654");
  });
});
