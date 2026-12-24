import type { ConnectRefusal } from '@/lib/accounts/provider-connect';

export const CONNECT_NOTICE_COOKIE = 'connect_notice';
export const CONNECT_NOTICE_SECONDS = 120;

export interface ConnectRefusalNotice {
    reason: ConnectRefusal | 'no_energy_products' | 'identity_conflict';
    /** Only for `owned_by_confirmed_account`. Lives in this httpOnly cookie, never in a URL or a log. */
    maskedEmail?: string;
}

export type ConnectNotice = ConnectRefusalNotice | { reason: 'connected' } | { reason: 'connected_no_products' };

const REASONS: readonly ConnectNotice['reason'][] = [
    'owned_by_confirmed_account', 'signed_in_account_not_empty', 'resolved_account_inactive', 'no_energy_products',
    'identity_conflict', 'connected', 'connected_no_products',
];

/** `maskEmail` output: one character, the mask, then the domain (no spaces, at most 253 characters). */
const MASKED_EMAIL = /^[^\s@]•••@[^\s@]{1,253}$/u;

interface CookieWriter {
    set(name: string, value: string, options: { httpOnly: boolean; sameSite: 'lax'; secure: boolean; path: string; maxAge: number }): unknown;
}
interface CookieReader {
    get(name: string): { value: string } | undefined;
}

/**
 * A message from the Tesla callback to /account, which reads it with `readConnectNotice` (reading does
 * not clear it). It lasts up to 120 seconds, or until a new Account attempt, a sign-out or a new session
 * clears it. Pass `secure` from `isSecureRequest(request)`.
 */
export function setConnectNotice(cookieStore: CookieWriter, notice: ConnectNotice, { secure }: { secure: boolean }): void {
    cookieStore.set(CONNECT_NOTICE_COOKIE, JSON.stringify(notice), {
        httpOnly: true, sameSite: 'lax', secure, path: '/', maxAge: CONNECT_NOTICE_SECONDS,
    });
}

/** Ends a notice early: a new Account attempt, a sign-out or a new session must not show a stale one. */
export function clearConnectNotice(cookieStore: { delete(name: string): unknown }): void {
    cookieStore.delete(CONNECT_NOTICE_COOKIE);
}

/** Invalid JSON or an unknown reason reads as no notice; an address that is not a masked one is dropped. */
export function readConnectNotice(cookieStore: CookieReader): ConnectNotice | null {
    const raw = cookieStore.get(CONNECT_NOTICE_COOKIE)?.value;
    if (!raw) return null;
    try {
        const parsed: unknown = JSON.parse(raw);
        if (typeof parsed !== 'object' || parsed === null) return null;
        const { reason, maskedEmail } = parsed as { reason?: unknown; maskedEmail?: unknown };
        const known = REASONS.find(candidate => candidate === reason);
        if (!known) return null;
        // The cookie is unsigned (a sibling subdomain could plant one), so only a string shaped like
        // `maskEmail`'s output, on the one reason that shows it, reaches the page.
        return known === 'owned_by_confirmed_account' && typeof maskedEmail === 'string' && MASKED_EMAIL.test(maskedEmail)
            ? { reason: known, maskedEmail }
            : { reason: known };
    } catch {
        return null;
    }
}
