import { errorFields, logEvent } from '@/lib/observability';
import { bumpFixedWindow, isUndefinedTable, secondsUntilWindowEnds, type CounterWindow } from '@/lib/fixed-window-counter';

/**
 * Per-grant request cap shared by every bearer-token integration route (MCP,
 * billing). Counts live in Postgres so all app instances add to the same
 * window; an in-memory counter would reset per instance.
 */
export const GRANT_RATE_LIMIT_MAX = 60;
export const GRANT_RATE_LIMIT_WINDOW_SECONDS = 60;

/** How long to ask callers to back off when the counter can't be read. */
export const GRANT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS = 5;

export type GrantRateLimitResult =
    | { allowed: true }
    | { allowed: false; reason: 'rate_limited' | 'unavailable'; retryAfterSeconds: number };

export async function checkGrantRateLimit(grantId: string, now: Date = new Date()): Promise<GrantRateLimitResult> {
    let counter: CounterWindow;
    try {
        counter = await bumpFixedWindow('GrantRateLimit', grantId, GRANT_RATE_LIMIT_WINDOW_SECONDS, now);
    } catch (error) {
        logEvent('warn', 'grant_rate_limit.error', { grantId, ...errorFields(error) });
        // A missing table is a deploy/migration ordering gap, not database distress:
        // let traffic through rather than turning it into an outage.
        if (isUndefinedTable(error)) return { allowed: true };
        // Otherwise fail closed. Auth just succeeded on this same database, so an
        // error here usually means it is overloaded or out of connections, and
        // letting the request through would add load exactly when it hurts.
        return { allowed: false, reason: 'unavailable', retryAfterSeconds: GRANT_RATE_LIMIT_UNAVAILABLE_RETRY_SECONDS };
    }
    if (counter.count <= GRANT_RATE_LIMIT_MAX) return { allowed: true };

    return {
        allowed: false,
        reason: 'rate_limited',
        retryAfterSeconds: secondsUntilWindowEnds(counter.windowStart, GRANT_RATE_LIMIT_WINDOW_SECONDS, now),
    };
}

/** HTTP status and JSON error body for a request the limiter refused. */
export function grantRateLimitRejection(result: { reason: 'rate_limited' | 'unavailable' }): { status: number; error: string } {
    return result.reason === 'rate_limited'
        ? { status: 429, error: 'rate_limited' }
        : { status: 503, error: 'temporarily_unavailable' };
}

export function grantRateLimitResponseHeaders(result: { retryAfterSeconds: number }): Record<string, string> {
    return { 'Retry-After': String(result.retryAfterSeconds) };
}
