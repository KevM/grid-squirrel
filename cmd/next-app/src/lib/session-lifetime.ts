// Configurable via Env (defaults: 7 days expiry, refresh if < 24h remaining)
const EXPIRY_DAYS = parseInt(process.env.JWT_EXPIRY_DAYS || '7', 10);
const REFRESH_HOURS = parseInt(process.env.JWT_REFRESH_THRESHOLD_HOURS || '24', 10);
const MAX_SESSION_DAYS = 90; // Absolute limit even with sliding refresh

export const COOKIE_MAX_AGE_SECONDS = EXPIRY_DAYS * 24 * 60 * 60;
export const REFRESH_THRESHOLD_SECONDS = REFRESH_HOURS * 60 * 60;
const MAX_SESSION_SECONDS = MAX_SESSION_DAYS * 24 * 60 * 60;

export function sessionDeadline(origin: number): number {
    return origin + MAX_SESSION_SECONDS;
}

export function isWithinSessionLifetime(origin: number, now: number): boolean {
    return origin <= now && now < sessionDeadline(origin);
}
