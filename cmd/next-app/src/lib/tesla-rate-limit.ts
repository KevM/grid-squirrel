import { TeslaRateLimitError } from './tesla-fleet-errors';

const RATE_LIMIT_MAX_RETRIES = 2;
const RATE_LIMIT_DEFAULT_DELAY_MS = 1000;
const RATE_LIMIT_MAX_DELAY_MS = 60_000;

/**
 * Parse an HTTP `Retry-After` header (delta-seconds or HTTP-date) into a delay
 * in milliseconds, falling back to a default and capping absurd values.
 */
function parseRetryAfter(header: string | null, now: number): number {
    if (!header) return RATE_LIMIT_DEFAULT_DELAY_MS;

    const seconds = Number(header);
    if (Number.isFinite(seconds)) {
        return Math.min(Math.max(seconds, 0) * 1000, RATE_LIMIT_MAX_DELAY_MS);
    }

    const dateMs = Date.parse(header);
    if (!Number.isNaN(dateMs)) {
        return Math.min(Math.max(dateMs - now, 0), RATE_LIMIT_MAX_DELAY_MS);
    }

    return RATE_LIMIT_DEFAULT_DELAY_MS;
}

/** Wait assumed when Tesla's 429 names no usable `Retry-After`. */
export const RATE_LIMIT_FALLBACK_WAIT_MS = 60_000;
/** Longest surfaced wait: a misread header must not park a client for weeks. */
const RATE_LIMIT_MAX_WAIT_MS = 24 * 60 * 60_000;
// IMF-fixdate, the HTTP-date form senders must use. Date.parse alone also accepts "-5" or "1.5".
const HTTP_DATE_PATTERN = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

/**
 * Tesla's retry deadline from a 429, uncapped by the in-process retry limit.
 * `source` says whether Tesla supplied it or the documented fallback was used.
 */
function parseRetryDeadline(header: string | null, now: number): { retryAt: Date; source: 'header' | 'fallback' } {
    const value = header?.trim() ?? '';
    let waitMs: number | null = null;
    if (/^\d+$/.test(value)) waitMs = Number(value) * 1000;
    else if (HTTP_DATE_PATTERN.test(value)) {
        const dateMs = Date.parse(value);
        if (!Number.isNaN(dateMs)) waitMs = Math.max(dateMs - now, 0);
    }
    if (waitMs === null) return { retryAt: new Date(now + RATE_LIMIT_FALLBACK_WAIT_MS), source: 'fallback' };
    return { retryAt: new Date(now + Math.min(waitMs, RATE_LIMIT_MAX_WAIT_MS)), source: 'header' };
}

// Interactive requests tolerate fractional delays. Scheduled callers need a strict
// header and the actual deadline, even when it exceeds the in-process sleep cap.
export function fleetRetryDelay(
    header: string | null, mode: 'retry' | 'surface' | undefined, attempts: number, now = Date.now(),
): number {
    if (mode === 'surface' || attempts >= RATE_LIMIT_MAX_RETRIES) {
        const { retryAt, source } = parseRetryDeadline(header, now);
        throw new TeslaRateLimitError(retryAt, source);
    }
    const delayMs = parseRetryAfter(header, now);
    console.warn(`Tesla API 429, retrying in ${delayMs}ms (attempt ${attempts + 1}/${RATE_LIMIT_MAX_RETRIES})`);
    return delayMs;
}
