import type { ConnectRefusal } from '@/lib/accounts/provider-connect';

export const CONNECT_NOTICE_COOKIE = 'connect_notice';
export const CONNECT_NOTICE_SECONDS = 120;

export interface ConnectNotice {
    reason: ConnectRefusal | 'no_energy_products' | 'identity_conflict';
    /** Only for `owned_by_confirmed_account`. Lives in this httpOnly cookie, never in a URL or a log. */
    maskedEmail?: string;
}

const REASONS: readonly ConnectNotice['reason'][] = [
    'owned_by_confirmed_account', 'signed_in_account_not_empty', 'resolved_account_inactive', 'no_energy_products',
    'identity_conflict',
];

interface CookieWriter {
    set(name: string, value: string, options: { httpOnly: boolean; sameSite: 'lax'; secure: boolean; path: string; maxAge: number }): unknown;
}
interface CookieReader {
    get(name: string): { value: string } | undefined;
}

/**
 * A message from the Tesla callback to /account, which reads it with `readConnectNotice` (reading does
 * not clear it). It lasts up to 120 seconds, or until a later success, a sign-out or a new session
 * clears it. Pass `secure` from `isSecureRequest(request)`.
 */
export function setConnectNotice(cookieStore: CookieWriter, notice: ConnectNotice, { secure }: { secure: boolean }): void {
    cookieStore.set(CONNECT_NOTICE_COOKIE, JSON.stringify(notice), {
        httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: CONNECT_NOTICE_SECONDS,
    });
}

/** Ends a notice early: a later success, a sign-out or a new session must not show a stale one. */
export function clearConnectNotice(cookieStore: { delete(name: string): unknown }): void {
    cookieStore.delete(CONNECT_NOTICE_COOKIE);
}

/** Invalid JSON, an unknown reason or a non-string address all read as no notice. */
export function readConnectNotice(cookieStore: CookieReader): ConnectNotice | null {
    const raw = cookieStore.get(CONNECT_NOTICE_COOKIE)?.value;
    if (!raw) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null) return null;
        const { reason, maskedEmail } = parsed as { reason?: unknown; maskedEmail?: unknown };
        const known = REASONS.find(candidate => candidate === reason);
        if (!known) return null;
        return typeof maskedEmail === 'string' ? { reason: known, maskedEmail } : { reason: known };
    } catch {
        return null;
    }
}
