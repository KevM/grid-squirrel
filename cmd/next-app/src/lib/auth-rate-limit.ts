import { createHash } from 'node:crypto';
import { bumpFixedWindow, isUndefinedTable, secondsUntilWindowEnds, type CounterWindow } from '@/lib/fixed-window-counter';
import { errorFields, logEvent } from '@/lib/observability';

const WINDOW_SECONDS = 3600;

/** Fixed hourly caps for sign-in flows. Each limit counts its own bucket. */
const AUTH_LIMITS = {
    send_per_address: { max: 5 },
    send_per_ip: { max: 20 },
    verify_per_ip: { max: 30 },
    passkey_options_per_ip: { max: 60 },
    passkey_verify_per_ip: { max: 30 },
    passkey_registration_per_account: { max: 40 },
    mobile_connect_ticket_per_account: { max: 20 },
} as const;

export type AuthLimit = keyof typeof AUTH_LIMITS;

export type AuthRateLimitResult =
    | { allowed: true }
    | { allowed: false; reason: 'rate_limited' | 'unavailable'; retryAfterSeconds: number };

/** How long to ask callers to back off when the counter can't be read. */
const UNAVAILABLE_RETRY_SECONDS = 5;

/**
 * Counts one attempt against `subject` (an address or IP) for `limit`. The
 * subject is hashed before it reaches the database, so buckets never hold it.
 */
export async function checkAuthRateLimit(limit: AuthLimit, subject: string, now: Date = new Date()): Promise<AuthRateLimitResult> {
    const bucket = `${limit}:${createHash('sha256').update(subject).digest('hex')}`;
    let counter: CounterWindow;
    try {
        counter = await bumpFixedWindow('AuthRateLimit', bucket, WINDOW_SECONDS, now);
    } catch (error) {
        logEvent('warn', 'auth_rate_limit.error', { limit, ...errorFields(error) });
        // A missing table means the deploy went live before its migration ran.
        if (isUndefinedTable(error)) return { allowed: true };
        // Fail closed: a counter error usually means the database is struggling.
        return { allowed: false, reason: 'unavailable', retryAfterSeconds: UNAVAILABLE_RETRY_SECONDS };
    }
    if (counter.count <= AUTH_LIMITS[limit].max) return { allowed: true };

    return {
        allowed: false,
        reason: 'rate_limited',
        retryAfterSeconds: secondsUntilWindowEnds(counter.windowStart, WINDOW_SECONDS, now),
    };
}

/** Caller address for IP-based limits: x-real-ip (set by the Vercel edge), else the first forwarded hop. */
export function requestIp(request: Request): string {
    const realIp = request.headers.get('x-real-ip')?.trim();
    if (realIp) return realIp;
    const forwardedFor = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim();
    if (forwardedFor) return forwardedFor;
    return 'unknown';
}
