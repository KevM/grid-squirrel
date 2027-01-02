import { safeTimingSafeEqual } from './trmnl-auth';
import { logEvent } from '@/lib/observability';
import type { TrmnlInstallation } from '@/lib/db';
import { decryptSecret, isEncryptedToken } from '@/lib/token-crypto';
import { installationTokenContext } from './installation-setup';

// A management JWT is not a device credential. Never load a home or delete
// a link unless the supplied bearer matches this installation's stored token.
export function matchesInstallationToken(token: string, stored: string | null | undefined): boolean {
    if (!token || !stored) return false;
    try {
        const expected = isEncryptedToken(stored) ? decryptSecret(stored, installationTokenContext('access_token')) : stored;
        return safeTimingSafeEqual(token, expected);
    } catch {
        logEvent('error', 'trmnl.credential.unreadable');
        return false;
    }
}

export function decodeInstallation(row: TrmnlInstallation | undefined): TrmnlInstallation | undefined {
    if (!row) return row;
    const { access_token_fp: _fingerprint, ...safe } = row as TrmnlInstallation & { access_token_fp?: string | null };
    void _fingerprint;
    return { ...safe, ...Object.fromEntries((['access_token', 'refresh_token'] as const).filter(column => column in row).map(column => {
        const value = row[column];
        return [column, value && isEncryptedToken(value) ? decryptSecret(value, installationTokenContext(column)) : value];
    })) };
}
