import type {
  CachedTelemetryRecord,
  Env,
  LastRefreshErrorRecord,
  LastUpstreamRecord,
  UpstreamCooldownRecord,
} from "./types.js";

export const DEFAULT_CACHE_TTL_SECONDS = 1800; // 30 minutes
export const DEFAULT_MONTHLY_HIT_CAP = 900; // 100-hit buffer below 1,000 Watt-tier limit
export const DEFAULT_FORCE_REFRESH_LIMIT_PER_HOUR = 4;
export const DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS = 3600; // 1 hour

const TELEMETRY_CACHE_PREFIX = "telemetry:latest:";
const NO_CONSUMPTION_CT_PREFIX = "telemetry:no_consumption_ct:";
const UPSTREAM_COOLDOWN_KEY = "quota:upstream_429_cooldown";
const LAST_UPSTREAM_KEY = "diag:last_upstream";
const LAST_REFRESH_ERROR_KEY = "diag:last_refresh_error";
const NO_CONSUMPTION_CT_TTL_SECONDS = 86_400; // 24 hours
const MONTHLY_COUNTER_TTL_SECONDS = 45 * 86_400; // 45 days
const FORCE_COUNTER_TTL_SECONDS = 7_200; // 2 hours
const DIAGNOSTIC_TTL_SECONDS = 30 * 86_400; // 30 days

function parsePositiveInt(raw: string | undefined, fallback: number, min = 1): number {
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw.trim(), 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return parsed;
}

export function getCacheTtlSeconds(env: Env): number {
  return parsePositiveInt(env.CACHE_TTL_SECONDS, DEFAULT_CACHE_TTL_SECONDS, 60);
}

/** Returns the monthly upstream hit cap (0 disables the local hard cap). */
export function getMonthlyHitCap(env: Env): number {
  return parsePositiveInt(env.MONTHLY_HIT_CAP, DEFAULT_MONTHLY_HIT_CAP, 0);
}

export function getRateLimitCooldownSeconds(env: Env): number {
  return parsePositiveInt(
    env.RATE_LIMIT_COOLDOWN_SECONDS,
    DEFAULT_RATE_LIMIT_COOLDOWN_SECONDS,
    60,
  );
}

export function getForceRefreshLimitPerHour(env: Env): number {
  return parsePositiveInt(env.FORCE_REFRESH_LIMIT_PER_HOUR, DEFAULT_FORCE_REFRESH_LIMIT_PER_HOUR, 0);
}

/** Returns UTC `YYYY-MM` bucket key for monthly quota tracking. */
export function getUtcMonthBucket(nowMs = Date.now()): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${year}-${month}`;
}

/** Returns UTC `YYYY-MM-DDTHH` bucket key for hourly forced-refresh limiting. */
export function getUtcHourBucket(nowMs = Date.now()): string {
  const date = new Date(nowMs);
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, "0");
  const day = String(date.getUTCDate()).padStart(2, "0");
  const hour = String(date.getUTCHours()).padStart(2, "0");
  return `${year}-${month}-${day}T${hour}`;
}

export function getMonthlyHitsKey(nowMs = Date.now()): string {
  return `quota:hits:${getUtcMonthBucket(nowMs)}`;
}

export function getForceRefreshKey(nowMs = Date.now()): string {
  return `quota:force:${getUtcHourBucket(nowMs)}`;
}

export async function getMonthlyHits(kv: KVNamespace, nowMs = Date.now()): Promise<number> {
  const raw = await kv.get(getMonthlyHitsKey(nowMs));
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function incrementMonthlyHits(
  kv: KVNamespace,
  delta = 1,
  nowMs = Date.now(),
): Promise<number> {
  const key = getMonthlyHitsKey(nowMs);
  const current = await getMonthlyHits(kv, nowMs);
  const next = current + delta;
  await kv.put(key, String(next), { expirationTtl: MONTHLY_COUNTER_TTL_SECONDS });
  return next;
}

export interface ForceRefreshDecision {
  allowed: boolean;
  used: number;
  limit: number;
  retryAfterSeconds: number;
}

/**
 * Checks and increments the hourly `?force=true` counter.
 */
export async function consumeForceRefreshQuota(
  kv: KVNamespace,
  env: Env,
  nowMs = Date.now(),
): Promise<ForceRefreshDecision> {
  const limit = getForceRefreshLimitPerHour(env);
  const secondsIntoHour = Math.floor((nowMs % 3_600_000) / 1000);
  const retryAfterSeconds = Math.max(1, 3600 - secondsIntoHour);

  if (limit === 0) {
    return { allowed: false, used: 0, limit: 0, retryAfterSeconds };
  }

  const key = getForceRefreshKey(nowMs);
  const raw = await kv.get(key);
  const current = raw ? Number.parseInt(raw, 10) : 0;
  const safeCurrent = Number.isFinite(current) && current > 0 ? current : 0;

  if (safeCurrent >= limit) {
    return { allowed: false, used: safeCurrent, limit, retryAfterSeconds };
  }

  const next = safeCurrent + 1;
  await kv.put(key, String(next), { expirationTtl: FORCE_COUNTER_TTL_SECONDS });
  return { allowed: true, used: next, limit, retryAfterSeconds: 0 };
}

export async function getCachedTelemetry(
  kv: KVNamespace,
  systemId: string,
): Promise<CachedTelemetryRecord | null> {
  const raw = await kv.get<CachedTelemetryRecord>(`${TELEMETRY_CACHE_PREFIX}${systemId}`, "json");
  if (!raw || typeof raw.fetchedAtMs !== "number" || !raw.telemetry) {
    return null;
  }
  return raw;
}

/**
 * Stores the latest normalized telemetry in KV scoped to `systemId` without a short KV expiration
 * so that stale readings remain available as a fallback if the monthly hit cap is reached.
 */
export async function setCachedTelemetry(
  kv: KVNamespace,
  systemId: string,
  record: CachedTelemetryRecord,
): Promise<void> {
  await kv.put(`${TELEMETRY_CACHE_PREFIX}${systemId}`, JSON.stringify(record));
}

export async function hasNoConsumptionCtFlag(kv: KVNamespace, systemId: string): Promise<boolean> {
  const raw = await kv.get(`${NO_CONSUMPTION_CT_PREFIX}${systemId}`);
  return raw === "1";
}

export async function setNoConsumptionCtFlag(kv: KVNamespace, systemId: string): Promise<void> {
  await kv.put(`${NO_CONSUMPTION_CT_PREFIX}${systemId}`, "1", {
    expirationTtl: NO_CONSUMPTION_CT_TTL_SECONDS,
  });
}

export async function getUpstreamCooldown(
  kv: KVNamespace,
  nowMs = Date.now(),
): Promise<UpstreamCooldownRecord | null> {
  const record = await kv.get<UpstreamCooldownRecord>(UPSTREAM_COOLDOWN_KEY, "json");
  if (!record || typeof record.untilMs !== "number" || record.untilMs <= nowMs) {
    return null;
  }
  return record;
}

export async function getForceRefreshesUsedThisHour(
  kv: KVNamespace,
  nowMs = Date.now(),
): Promise<number> {
  const raw = await kv.get(getForceRefreshKey(nowMs));
  if (!raw) return 0;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

export async function setUpstreamCooldown(
  kv: KVNamespace,
  record: UpstreamCooldownRecord,
  ttlSeconds: number,
): Promise<void> {
  await kv.put(UPSTREAM_COOLDOWN_KEY, JSON.stringify(record), {
    expirationTtl: Math.max(60, Math.ceil(ttlSeconds)),
  });
}

export async function getLastUpstreamRecord(kv: KVNamespace): Promise<LastUpstreamRecord | null> {
  const record = await kv.get<LastUpstreamRecord>(LAST_UPSTREAM_KEY, "json");
  if (!record || typeof record.status !== "number" || typeof record.at !== "string") {
    return null;
  }
  return record;
}

export async function setLastUpstreamRecord(
  kv: KVNamespace,
  record: LastUpstreamRecord,
): Promise<void> {
  await kv.put(LAST_UPSTREAM_KEY, JSON.stringify(record), {
    expirationTtl: DIAGNOSTIC_TTL_SECONDS,
  });
}

export async function getLastRefreshError(kv: KVNamespace): Promise<LastRefreshErrorRecord | null> {
  const record = await kv.get<LastRefreshErrorRecord>(LAST_REFRESH_ERROR_KEY, "json");
  if (!record || typeof record.message !== "string" || typeof record.at !== "string") {
    return null;
  }
  return record;
}

export async function setLastRefreshError(
  kv: KVNamespace,
  record: LastRefreshErrorRecord,
): Promise<void> {
  await kv.put(LAST_REFRESH_ERROR_KEY, JSON.stringify(record), {
    expirationTtl: DIAGNOSTIC_TTL_SECONDS,
  });
}

export async function clearLastRefreshError(kv: KVNamespace): Promise<void> {
  await kv.delete(LAST_REFRESH_ERROR_KEY);
}
