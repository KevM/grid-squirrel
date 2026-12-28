import type { Env } from "./types.js";

export const ENPHASE_API_ORIGIN = "https://api.enphaseenergy.com";

/**
 * Verifies that any outbound request URL strictly targets https://api.enphaseenergy.com.
 * Prevents accidental SSRF, redirect leakage, or telemetry to any other domain.
 */
export function assertEnphaseUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (parsed.origin !== ENPHASE_API_ORIGIN) {
    throw new Error(`Blocked outbound request to disallowed origin: ${parsed.origin}`);
  }
  return parsed;
}

/**
 * Constant-time string comparison using SHA-256 digests so lengths never leak.
 * Uses Cloudflare Workers' `crypto.subtle.timingSafeEqual` when available and
 * falls back to a constant-time XOR loop over the 32-byte digests for Node/test runtimes.
 */
export async function constantTimeEqual(a: string, b: string): Promise<boolean> {
  const encoder = new TextEncoder();
  const [digestA, digestB] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(a)),
    crypto.subtle.digest("SHA-256", encoder.encode(b)),
  ]);

  const subtle = crypto.subtle as SubtleCrypto & {
    timingSafeEqual?: (a: ArrayBuffer | ArrayBufferView, b: ArrayBuffer | ArrayBufferView) => boolean;
  };
  if (typeof subtle.timingSafeEqual === "function") {
    return subtle.timingSafeEqual(digestA, digestB);
  }

  const bytesA = new Uint8Array(digestA);
  const bytesB = new Uint8Array(digestB);
  let diff = 0;
  for (let i = 0; i < bytesA.length; i++) {
    diff |= (bytesA[i] ?? 0) ^ (bytesB[i] ?? 0);
  }
  return diff === 0;
}

/**
 * Validates `Authorization: Bearer <token>` against `env.PROXY_AUTH_TOKEN`
 * using constant-time comparison. Fails closed if `PROXY_AUTH_TOKEN` is unset or empty.
 */
export async function verifyBearerAuth(request: Request, env: Env): Promise<boolean> {
  const expected = env.PROXY_AUTH_TOKEN?.trim();
  if (!expected) {
    return false;
  }

  const header = request.headers.get("Authorization");
  if (!header) {
    return false;
  }

  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match || !match[1]) {
    return false;
  }

  return constantTimeEqual(match[1], expected);
}

export interface CorsDecision {
  /** True when the request is allowed to proceed (no Origin header, or Origin is explicitly allowlisted). */
  allowed: boolean;
  /** The exact Origin to echo in `Access-Control-Allow-Origin`, or null for non-CORS requests. */
  allowOrigin: string | null;
}

/**
 * Parses `ALLOWED_ORIGINS` (comma-separated) and evaluates whether an inbound request
 * passes strict CORS policy.
 *
 * - Requests without an `Origin` header (e.g. server-to-server calls from Grid Squirrel) are allowed.
 * - Requests with an `Origin` header are denied unless the exact origin appears in `ALLOWED_ORIGINS`.
 */
export function evaluateCors(request: Request, env: Env): CorsDecision {
  const origin = request.headers.get("Origin");
  if (!origin) {
    return { allowed: true, allowOrigin: null };
  }

  const configured = (env.ALLOWED_ORIGINS ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);

  if (configured.includes(origin)) {
    return { allowed: true, allowOrigin: origin };
  }

  return { allowed: false, allowOrigin: null };
}

export function applyCorsHeaders(headers: Headers, allowOrigin: string | null): void {
  if (!allowOrigin) {
    return;
  }
  headers.set("Access-Control-Allow-Origin", allowOrigin);
  headers.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  headers.set("Access-Control-Allow-Headers", "Authorization, Content-Type");
  headers.set(
    "Access-Control-Expose-Headers",
    "X-Cache, X-Upstream-Hits-Month, X-Upstream-Hit-Cap, X-Proxy-Version, Retry-After",
  );
  headers.set("Vary", "Origin");
}

/**
 * Parses a named cookie value from the `Cookie` request header.
 */
export function getCookie(request: Request, name: string): string | null {
  const header = request.headers.get("Cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

/**
 * Verifies a candidate secret against `env.PROXY_AUTH_TOKEN` in constant time.
 */
export async function verifyProxyTokenValue(candidate: string, env: Env): Promise<boolean> {
  const expected = env.PROXY_AUTH_TOKEN?.trim();
  if (!expected || !candidate) {
    return false;
  }
  return constantTimeEqual(candidate.trim(), expected);
}

/**
 * Generates a cryptographically random hex string (e.g. for OAuth CSRF `state` or lock IDs).
 */
export function randomHex(byteLength = 32): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

/**
 * Escapes untrusted strings before interpolating into HTML confirmation pages.
 */
export function escapeHtml(input: string): string {
  return input
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}
