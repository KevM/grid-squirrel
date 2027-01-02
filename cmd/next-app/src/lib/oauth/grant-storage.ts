import { createHash, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';

export function sha256Buffer(value: string): Buffer {
    return createHash('sha256').update(value).digest();
}

export function generateOpaqueToken(prefix = ''): string {
    return `${prefix}${randomBytes(32).toString('base64url')}`;
}

export async function revokeGrantAndTokens(client: PoolClient, grantId: string): Promise<void> {
    await client.query(
        `UPDATE "OAuthGrant" SET revoked_at = COALESCE(revoked_at, now()) WHERE id = $1`,
        [grantId],
    );
    await revokeGrantTokens(client, grantId);
}

export async function revokeGrantTokens(client: PoolClient, grantId: string): Promise<void> {
    await client.query(
        `UPDATE "OAuthToken" SET revoked_at = COALESCE(revoked_at, now()) WHERE grant_id = $1`,
        [grantId],
    );
}

export function membershipLost(error: unknown): boolean {
    return error instanceof Object && 'code' in error && error.code === '23503'
        && 'constraint' in error && error.constraint === 'oauth_grant_membership';
}

/** Limit activity writes even when the same grant is used for frequent reads. */
export async function recordGrantUse(db: Pick<PoolClient, 'query'>, grantId: string): Promise<void> {
    await db.query(
        `UPDATE "OAuthGrant"
         SET last_used_at = now()
         WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '15 minutes')`,
        [grantId],
    );
}
