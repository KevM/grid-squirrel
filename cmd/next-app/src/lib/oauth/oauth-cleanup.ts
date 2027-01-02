import { pool } from '../db';

export interface OAuthCleanupCounts {
    deletedClients: number;
    deletedAuthCodes: number;
    deletedTokens: number;
    deletedGrants: number;
}

export async function cleanupExpiredOAuthRecords(): Promise<OAuthCleanupCounts> {
    const clientsRes = await pool.query(
        `DELETE FROM "OAuthClient" c
         WHERE (
             c.last_used_at IS NULL
             AND c.created_at < now() - interval '24 hours'
             AND NOT EXISTS (SELECT 1 FROM "OAuthGrant" g WHERE g.client_id = c.client_id)
             AND NOT EXISTS (
                 SELECT 1 FROM "OAuthAuthCode" a
                 WHERE a.client_id = c.client_id AND a.consumed_at IS NULL AND a.expires_at > now()
             )
         ) OR (
             COALESCE(c.last_used_at, c.created_at) < now() - interval '90 days'
             AND NOT EXISTS (
                 SELECT 1 FROM "OAuthGrant" g
                 WHERE g.client_id = c.client_id AND g.revoked_at IS NULL AND g.max_expires_at > now()
             )
         )`,
    );

    const codesRes = await pool.query(
        `DELETE FROM "OAuthAuthCode"
         WHERE expires_at < now() - interval '1 hour'
            OR consumed_at < now() - interval '24 hours'`,
    );

    const tokensRes = await pool.query(
        `DELETE FROM "OAuthToken" t
         WHERE (
             t.kind = 'access'
             AND (t.expires_at < now() - interval '24 hours' OR t.revoked_at < now() - interval '24 hours')
         ) OR (
             t.kind = 'refresh'
             AND t.expires_at < now() - interval '7 days'
             AND EXISTS (
                 SELECT 1 FROM "OAuthGrant" g
                 WHERE g.id = t.grant_id
                   AND (g.revoked_at IS NOT NULL OR g.max_expires_at < now())
             )
         )`,
    );

    const grantsRes = await pool.query(
        `DELETE FROM "OAuthGrant"
         WHERE revoked_at < now() - interval '90 days'
            OR max_expires_at < now() - interval '90 days'`,
    );

    return {
        deletedClients: clientsRes.rowCount ?? 0,
        deletedAuthCodes: codesRes.rowCount ?? 0,
        deletedTokens: tokensRes.rowCount ?? 0,
        deletedGrants: grantsRes.rowCount ?? 0,
    };
}
