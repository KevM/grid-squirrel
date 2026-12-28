import { beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkerHandler } from "../src/index.js";
import { _resetInFlightRefreshForTests, getStoredTokens, saveStoredTokens, saveSystemId } from "../src/oauth.js";
import { getMonthlyHitsKey } from "../src/quota.js";
import { assertEnphaseUrl, constantTimeEqual } from "../src/security.js";
import type { DiagnosticsResponse, Env, NormalizedTelemetry } from "../src/types.js";

/** Minimal in-memory Cloudflare KVNamespace mock for unit tests. */
class MemoryKV {
  store = new Map<string, { value: string; expirationTtl?: number }>();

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

describe("security helpers", () => {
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
});

describe("enphase-grid-squirrel-proxy worker", () => {
  let kv: MemoryKV;
  let nowMs: number;

  beforeEach(() => {
    kv = new MemoryKV();
    nowMs = Date.parse("2026-12-28T16:00:00.000Z");
    _resetInFlightRefreshForTests();
  });

  it("returns unauthenticated /health status without leaking secrets", async () => {
    const env = makeEnv(kv);
    const handler = createWorkerHandler({ nowFn: () => nowMs });

    const res1 = await handler.fetch!(new Request("https://proxy.example.workers.dev/health"), env, {} as ExecutionContext);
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

    const res2 = await handler.fetch!(new Request("https://proxy.example.workers.dev/health"), env, {} as ExecutionContext);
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

    // Missing bearer token -> 401
    const unauth = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry"),
      env,
      {} as ExecutionContext,
    );
    expect(unauth.status).toBe(401);

    // Wrong bearer token -> 401
    const wrong = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        headers: { Authorization: "Bearer wrong-token" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(wrong.status).toBe(401);

    // Cross-origin request denied by default when ALLOWED_ORIGINS is empty -> 403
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

    // Preflight denied when ALLOWED_ORIGINS is empty
    const deniedPreflight = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        method: "OPTIONS",
        headers: { Origin: "https://app.example.com" },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(deniedPreflight.status).toBe(403);

    // Preflight allowed when origin is explicitly listed
    const corsEnv = makeEnv(kv, { ALLOWED_ORIGINS: "https://app.example.com, https://other.example.com" });
    const allowedPreflight = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", {
        method: "OPTIONS",
        headers: { Origin: "https://app.example.com" },
      }),
      corsEnv,
      {} as ExecutionContext,
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("Access-Control-Allow-Origin")).toBe("https://app.example.com");
  });

  it("completes /oauth/login and /oauth/callback with Basic Auth and single-use state", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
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
            systems: [{ system_id: 987654, status: "normal" }],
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

    // 1. /oauth/login redirects with state stored in KV (600s TTL)
    const loginRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/oauth/login"),
      env,
      {} as ExecutionContext,
    );
    expect(loginRes.status).toBe(302);
    const location = new URL(loginRes.headers.get("Location")!);
    expect(location.origin).toBe("https://api.enphaseenergy.com");
    expect(location.pathname).toBe("/oauth/authorize");
    const state = location.searchParams.get("state")!;
    expect(state.length).toBeGreaterThanOrEqual(32);
    expect(kv.store.get(`enphase:oauth:state:${state}`)?.expirationTtl).toBe(600);

    // 2. /oauth/callback exchanges code, caches system_id, and deletes state
    const cbRes = await handler.fetch!(
      new Request(`https://proxy.example.workers.dev/oauth/callback?code=auth-code-1&state=${state}`),
      env,
      {} as ExecutionContext,
    );
    expect(cbRes.status).toBe(200);
    const html = await cbRes.text();
    expect(html).toContain("Enphase Account Connected");
    expect(html).not.toContain("initial-access-token");

    const stored = await getStoredTokens(env.ENPHASE_KV);
    expect(stored?.access_token).toBe("initial-access-token");
    expect(stored?.refresh_token).toBe("initial-refresh-token");
    expect(await env.ENPHASE_KV.get("enphase:system_id")).toBe("987654");

    // 3. Replaying the same state is rejected
    const replayRes = await handler.fetch!(
      new Request(`https://proxy.example.workers.dev/oauth/callback?code=auth-code-1&state=${state}`),
      env,
      {} as ExecutionContext,
    );
    expect(replayRes.status).toBe(400);
  });

  it("coalesces concurrent token refreshes within 5 minutes of expiry and rotates refresh_token atomically", async () => {
    const env = makeEnv(kv);
    // Token expires in 2 minutes (within 5-minute refresh buffer)
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "expiring-access",
      refresh_token: "old-refresh",
      expires_at: nowMs + 2 * 60 * 1000,
      updated_at: new Date(nowMs - 3_600_000).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "555555");

    let refreshCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        refreshCalls += 1;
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
              { end_at: 1700000900, enwh: 450 }, // 450 Wh in 900s = 1800 W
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
    const [r1, r2] = await Promise.all([
      handler.fetch!(
        new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
        env,
        {} as ExecutionContext,
      ),
      handler.fetch!(
        new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
        env,
        {} as ExecutionContext,
      ),
    ]);

    expect(r1.status).toBe(200);
    expect(r2.status).toBe(200);
    expect(refreshCalls).toBe(1);

    const updated = await getStoredTokens(env.ENPHASE_KV);
    expect(updated?.access_token).toBe("rotated-access");
    expect(updated?.refresh_token).toBe("rotated-refresh");
  });

  it("caches telemetry for CACHE_TTL_SECONDS, handles missing consumption CT, and enforces ?force=true hourly limit", async () => {
    const env = makeEnv(kv, { FORCE_REFRESH_LIMIT_PER_HOUR: "2" });
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    let summaryCalls = 0;
    let consumptionCalls = 0;
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/summary")) {
        summaryCalls += 1;
        return new Response(
          JSON.stringify({
            current_power: 4100,
            energy_today: 18200,
            energy_lifetime: 12345678,
            last_report_at: Math.floor(nowMs / 1000),
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.includes("/telemetry/consumption_meter")) {
        consumptionCalls += 1;
        // Simulate system without consumption CTs
        return new Response("Not Found", { status: 404 });
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });
    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };

    // 1. Cold fetch -> MISS (2 hits: summary + consumption_meter 404)
    const missRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(missRes.status).toBe(200);
    expect(missRes.headers.get("X-Cache")).toBe("MISS");
    expect(missRes.headers.get("X-Upstream-Hits-Month")).toBe("2");
    const missBody = (await missRes.json()) as NormalizedTelemetry;
    expect(missBody.cached).toBe(false);
    expect(missBody.cacheAgeSeconds).toBe(0);
    expect(missBody.productionWatts).toBe(4100);
    expect(missBody.consumptionWatts).toBeNull();
    expect(missBody.energyTodayWh).toBe(18200);
    expect(missBody.lifetimeWh).toBe(12345678);

    // 2. 10 minutes later -> HIT (0 additional upstream calls)
    nowMs += 600_000;
    const hitRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(hitRes.status).toBe(200);
    expect(hitRes.headers.get("X-Cache")).toBe("HIT");
    expect(hitRes.headers.get("X-Upstream-Hits-Month")).toBe("2");
    const hitBody = (await hitRes.json()) as NormalizedTelemetry;
    expect(hitBody.cached).toBe(true);
    expect(hitBody.cacheAgeSeconds).toBe(600);
    expect(summaryCalls).toBe(1);
    expect(consumptionCalls).toBe(1);

    // 3. First ?force=true -> bypasses cache; skips consumption_meter because no-CT flag is cached!
    const force1 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry?force=true", {
        headers: authHeaders,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(force1.status).toBe(200);
    expect(force1.headers.get("X-Cache")).toBe("MISS");
    expect(force1.headers.get("X-Upstream-Hits-Month")).toBe("3");
    expect(summaryCalls).toBe(2);
    expect(consumptionCalls).toBe(1);

    // 4. Second ?force=true -> allowed (2/2)
    const force2 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry?force=true", {
        headers: authHeaders,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(force2.status).toBe(200);

    // 5. Third ?force=true within same UTC hour -> 429 rate limited
    const force3 = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry?force=true", {
        headers: authHeaders,
      }),
      env,
      {} as ExecutionContext,
    );
    expect(force3.status).toBe(429);
    expect(force3.headers.get("Retry-After")).toBeTruthy();
  });

  it("refuses upstream calls at MONTHLY_HIT_CAP and serves stale cache with warning", async () => {
    const env = makeEnv(kv, { MONTHLY_HIT_CAP: "900" });
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    // Seed an expired cache entry (2 hours old) and set monthly hits to 900 (cap)
    await env.ENPHASE_KV.put(
      "telemetry:latest",
      JSON.stringify({
        fetchedAtMs: nowMs - 7_200_000,
        telemetry: {
          timestamp: new Date(nowMs - 7_200_000).toISOString(),
          productionWatts: 2500,
          consumptionWatts: 1100,
          energyTodayWh: 9000,
          lifetimeWh: 5000000,
        },
      }),
    );
    await env.ENPHASE_KV.put(getMonthlyHitsKey(nowMs), "900");

    const fetchMock = vi.fn(() => {
      throw new Error("Should never call upstream once MONTHLY_HIT_CAP is reached");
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

    expect(res.status).toBe(200);
    expect(res.headers.get("X-Cache")).toBe("STALE");
    expect(res.headers.get("X-Upstream-Hits-Month")).toBe("900");
    expect(fetchMock).not.toHaveBeenCalled();

    const body = (await res.json()) as NormalizedTelemetry;
    expect(body.cached).toBe(true);
    expect(body.stale).toBe(true);
    expect(body.cacheAgeSeconds).toBe(7200);
    expect(body.warning).toMatch(/hit cap reached/i);
    expect(body.productionWatts).toBe(2500);
  });

  it("supports MONTHLY_HIT_CAP=0 and reactive upstream 429 cooldown with safe header logging", async () => {
    const env = makeEnv(kv, { MONTHLY_HIT_CAP: "0", RATE_LIMIT_COOLDOWN_SECONDS: "3600" });
    await saveStoredTokens(env.ENPHASE_KV, {
      access_token: "valid-access",
      refresh_token: "valid-refresh",
      expires_at: nowMs + 86_400_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await saveSystemId(env.ENPHASE_KV, "777777");

    // Seed expired cache and counter already at 1050 (past 900/1000)
    await env.ENPHASE_KV.put(
      "telemetry:latest",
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
      return new Response("Too Many Requests", {
        status: 429,
        headers: {
          "Retry-After": "120",
          "X-RateLimit-Remaining": "0",
          "Set-Cookie": "secret-cookie=should-never-log",
        },
      });
    });

    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    const authHeaders = { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` };

    // 1. MONTHLY_HIT_CAP=0 allows the upstream call past 1050; Enphase returns 429
    const firstRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(firstRes.status).toBe(200);
    expect(firstRes.headers.get("X-Cache")).toBe("STALE");
    expect(firstRes.headers.get("Retry-After")).toBe("120");
    expect(firstRes.headers.get("X-Upstream-Hit-Cap")).toBe("unlimited");
    expect(firstRes.headers.get("X-Upstream-Hits-Month")).toBe("1051");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Structured log captured rate-limit headers without leaking API key or cookies
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const logged = String(warnSpy.mock.calls[0]?.[0] ?? "");
    expect(logged).toContain("enphase_upstream_response");
    expect(logged).toContain("x-ratelimit-remaining");
    expect(logged).toContain("retry-after");
    expect(logged).not.toContain("test-api-key");
    expect(logged).not.toContain("secret-cookie");

    // 2. Subsequent call during 120s cooldown serves stale cache without hitting Enphase again
    nowMs += 30_000;
    const secondRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/telemetry", { headers: authHeaders }),
      env,
      {} as ExecutionContext,
    );
    expect(secondRes.status).toBe(200);
    expect(secondRes.headers.get("X-Cache")).toBe("STALE");
    expect(secondRes.headers.get("Retry-After")).toBe("90");
    expect(fetchMock).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it("renders guided setup checklist at GET / without leaking secret values", async () => {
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
    expect(incompleteHtml).toContain("ENPHASE_CLIENT_SECRET");
    expect(incompleteHtml).not.toContain("test-api-key");
    expect(incompleteHtml).not.toContain("super-secret-proxy-token-123456");

    const readyEnv = makeEnv(kv);
    await saveStoredTokens(readyEnv.ENPHASE_KV, {
      access_token: "tok",
      refresh_token: "ref",
      expires_at: nowMs + 3_600_000,
      updated_at: new Date(nowMs).toISOString(),
    });
    await readyEnv.ENPHASE_KV.put(
      "enphase:system_info",
      JSON.stringify({ systemId: "987654", name: "Smith Residence" }),
    );

    const readyRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/"),
      readyEnv,
      {} as ExecutionContext,
    );
    const readyHtml = await readyRes.text();
    expect(readyHtml).toContain("Ready for Grid Squirrel");
    expect(readyHtml).toContain("Smith Residence");
    expect(readyHtml).toContain("https://proxy.example.workers.dev");
  });

  it("serves secret-free /v1/diagnostics and displays multi-system details on /oauth/callback", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url === "https://api.enphaseenergy.com/oauth/token") {
        return new Response(
          JSON.stringify({
            access_token: "diag-access-token",
            refresh_token: "diag-refresh-token",
            expires_in: 86400,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      if (url.startsWith("https://api.enphaseenergy.com/api/v4/systems")) {
        return new Response(
          JSON.stringify({
            systems: [
              { system_id: 111111, name: "Main House", status: "normal" },
              { system_id: 222222, name: "Guest Cottage", status: "normal" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      }
      throw new Error(`Unexpected URL: ${url}`);
    });

    const env = makeEnv(kv);
    const handler = createWorkerHandler({
      fetchFn: fetchMock as unknown as typeof fetch,
      nowFn: () => nowMs,
    });

    // Complete OAuth callback with 2 systems
    const loginRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/oauth/login"),
      env,
      {} as ExecutionContext,
    );
    const state = new URL(loginRes.headers.get("Location")!).searchParams.get("state")!;
    const cbRes = await handler.fetch!(
      new Request(`https://proxy.example.workers.dev/oauth/callback?code=abc&state=${state}`),
      env,
      {} as ExecutionContext,
    );
    expect(cbRes.status).toBe(200);
    const cbHtml = await cbRes.text();
    expect(cbHtml).toContain("Main House");
    expect(cbHtml).toContain("Guest Cottage");
    expect(cbHtml).toContain("Multiple Enphase Systems Found");

    // Unauthenticated /v1/diagnostics -> 401
    const unauthDiag = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/diagnostics"),
      env,
      {} as ExecutionContext,
    );
    expect(unauthDiag.status).toBe(401);

    // Authenticated /v1/diagnostics -> full secret-free snapshot
    const diagRes = await handler.fetch!(
      new Request("https://proxy.example.workers.dev/v1/diagnostics", {
        headers: { Authorization: `Bearer ${env.PROXY_AUTH_TOKEN}` },
      }),
      env,
      {} as ExecutionContext,
    );
    expect(diagRes.status).toBe(200);
    expect(diagRes.headers.get("X-Proxy-Version")).toBe("1.0.0");
    const diagText = await diagRes.text();
    expect(diagText).not.toContain("diag-access-token");
    expect(diagText).not.toContain("diag-refresh-token");
    expect(diagText).not.toContain("test-api-key");
    expect(diagText).not.toContain("111111");

    const diag = JSON.parse(diagText) as DiagnosticsResponse;
    expect(diag.version).toBe("1.0.0");
    expect(diag.configCheck.hasApiKey).toBe(true);
    expect(diag.configCheck.corsMode).toBe("deny_all_browser_origins");
    expect(diag.oauth.authorized).toBe(true);
    expect(diag.system.systemIdConfigured).toBe(true);
    expect(diag.system.systemName).toBe("Main House");
    expect(diag.system.availableSystemsCount).toBe(2);
    expect(diag.quota.hitsUsedMonth).toBe(1);
    expect(diag.lastUpstream?.path).toBe("/api/v4/systems");
    expect(diag.lastUpstream?.status).toBe(200);
  });
});
