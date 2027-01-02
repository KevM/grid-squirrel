import type { PoolClient } from 'pg';
import { generateOpaqueToken, sha256Buffer } from './grant-storage';
import {
    ACCESS_TOKEN_PREFIX,
    ACCESS_TOKEN_TTL_SECONDS,
    REFRESH_TOKEN_PREFIX,
    REFRESH_TOKEN_TTL_SECONDS,
    type OAuthScope,
} from './types';

/** Initial exchange and rotation issue the same pair inside the caller's transaction. */
export async function issueTokenPair(
    client: PoolClient,
    grant: { id: string; client_id: string; scopes: OAuthScope[]; max_expires_at: Date },
) {
    const { id: grantId, max_expires_at: maxExpiresAt } = grant;
    const accessToken = generateOpaqueToken(ACCESS_TOKEN_PREFIX);
    const refreshToken = generateOpaqueToken(REFRESH_TOKEN_PREFIX);
    const nowMs = Date.now();
    const accessExpiresAt = new Date(nowMs + ACCESS_TOKEN_TTL_SECONDS * 1000);
    const refreshExpiresAt = new Date(
        Math.min(nowMs + REFRESH_TOKEN_TTL_SECONDS * 1000, maxExpiresAt.getTime()),
    );

    await client.query(
        `INSERT INTO "OAuthToken" (token_hash, grant_id, kind, expires_at)
         VALUES ($1, $2, 'access', $3)`,
        [sha256Buffer(accessToken), grantId, accessExpiresAt],
    );
    await client.query(
        `INSERT INTO "OAuthToken" (token_hash, grant_id, kind, expires_at)
         VALUES ($1, $2, 'refresh', $3)`,
        [sha256Buffer(refreshToken), grantId, refreshExpiresAt],
    );

    return {
        ok: true as const,
        accessToken,
        refreshToken,
        expiresIn: ACCESS_TOKEN_TTL_SECONDS,
        scope: grant.scopes.join(' '),
        grantId,
        clientId: grant.client_id,
    };
}
