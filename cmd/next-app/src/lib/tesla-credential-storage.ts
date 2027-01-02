import { createHash } from 'node:crypto';
import { decryptToken, encryptToken, tokenFingerprint } from './token-crypto';

/** Decrypt the token columns of a `User` row in place of the stored envelope. */
export function decryptUserTokens<T extends { access_token?: string | null; refresh_token?: string | null }>(row: T, userId: string): T {
    if ('access_token' in row) row = { ...row, access_token: decryptToken(row.access_token, 'access_token', userId) };
    if ('refresh_token' in row) row = { ...row, refresh_token: decryptToken(row.refresh_token, 'refresh_token', userId) };
    return row;
}
/** Both login and refresh must store the fingerprint with the encrypted pair. */
export function encodeCredentials(userId: string, access: string, refresh: string) {
    return {
        encryptedAccess: encryptToken(access, 'access_token', userId),
        encryptedRefresh: encryptToken(refresh, 'refresh_token', userId),
        fingerprint: tokenFingerprint(refresh),
    };
}

/** Log correlation only. Never use this in a grant comparison. */
export function credentialId(value: string): string {
    return createHash('sha256').update(value).digest('hex').slice(0, 16);
}
