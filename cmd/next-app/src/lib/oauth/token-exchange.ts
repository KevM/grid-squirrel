import { mappedHomeGuard } from '../home-membership-access';
import { randomUUID } from 'node:crypto';
import type { PoolClient } from 'pg';
import { pool } from '../db';
import {
    ACCESS_TOKEN_PREFIX,
    ACCESS_TOKEN_TTL_SECONDS,
    AUTH_CODE_TTL_SECONDS,
    GRANT_MAX_TTL_SECONDS,
    REFRESH_TOKEN_PREFIX,
    REFRESH_TOKEN_TTL_SECONDS,
    type OAuthScope,
} from './types';
import { verifyPkceS256 } from './validation';
import { sha256Buffer, generateOpaqueToken, revokeGrantAndTokens, membershipLost } from './grant-storage';

export interface CreateAuthCodeInput {
    clientId: string;
    clientName: string;
    clientUri: string | null;
    userId: string;
    redirectUri: string;
    codeChallenge: string;
    resource: string;
    scopes: OAuthScope[];
    siteIds: string[];
    /** The session_version the approving session was validated at. */
    sessionVersion: number;
}

export type TokenExchangeResult =
    | {
          ok: true;
          accessToken: string;
          refreshToken: string;
          expiresIn: number;
          scope: string;
          grantId: string;
          clientId: string;
      }
    | {
          ok: false;
          error: 'invalid_grant' | 'invalid_request';
          errorDescription: string;
      };

interface AuthCodeRow {
    client_id: string;
    client_name: string;
    client_uri: string | null;
    user_id: string;
    redirect_uri: string;
    code_challenge: string;
    resource: string;
    scopes: OAuthScope[];
    site_ids: string[];
    session_version: number;
}

interface GrantRow {
    id: string;
    user_id: string;
    client_id: string;
    resource: string;
    scopes: OAuthScope[];
    max_expires_at: Date;
    revoked_at: Date | null;
    session_version: number;
}

async function issueTokenPair(
    client: PoolClient,
    grantId: string,
    maxExpiresAt: Date,
): Promise<{ accessToken: string; refreshToken: string }> {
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

    return { accessToken, refreshToken };
}

export async function createAuthCode(
    input: CreateAuthCodeInput,
): Promise<{ code: string; expiresAt: Date } | null> {
    const code = generateOpaqueToken();
    const expiresAt = new Date(Date.now() + AUTH_CODE_TTL_SECONDS * 1000);
    // Stamp the approving session's session_version and insert only while it is
    // still the user's (and the user is active), in one statement: a "Sign out
    // everywhere" that lands after the decision's session check refuses the code
    // instead of it inheriting the new version.
    const res = await pool.query(
        `INSERT INTO "OAuthAuthCode" (
            code_hash, client_id, client_name, client_uri, user_id,
            redirect_uri, code_challenge, resource, scopes, site_ids, expires_at, session_version
         )
         SELECT $1::bytea, $2, $3, $4, u.id, $6, $7, $8, $9::text[], $10::text[], $11::timestamptz, u.session_version
         FROM "User" u
         WHERE u.id = $5 AND u.is_active = true AND u.session_version = $12`,
        [
            sha256Buffer(code),
            input.clientId,
            input.clientName,
            input.clientUri,
            input.userId,
            input.redirectUri,
            input.codeChallenge,
            input.resource,
            input.scopes,
            input.siteIds,
            expiresAt,
            input.sessionVersion,
        ],
    );
    // Null: the user is inactive or missing, or the approving session was signed out everywhere.
    if (res.rowCount !== 1) return null;
    return { code, expiresAt };
}

// A replay must commit its revocation even though the exchange failed.
async function finishRejectedExchange(client: PoolClient, replayedGrant: string | null) {
    if (!replayedGrant) return client.query('ROLLBACK');
    await revokeGrantAndTokens(client, replayedGrant);
    return client.query('COMMIT');
}

export async function exchangeAuthCode(input: {
    code: string;
    clientId: string;
    redirectUri: string;
    codeVerifier: string;
    resource: string;
}): Promise<TokenExchangeResult> {
    if (!input.code) {
        return { ok: false, error: 'invalid_grant', errorDescription: 'Authorization code is invalid or expired' };
    }
    const codeHash = sha256Buffer(input.code);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const consumeRes = await client.query<AuthCodeRow>(
            // Redeemable only while the user is active and has not signed out
            // everywhere since consent (session_version unchanged).
            `UPDATE "OAuthAuthCode" c
             SET consumed_at = now()
             FROM "User" u
             WHERE c.code_hash = $1
               AND c.consumed_at IS NULL
               AND c.expires_at > now()
               AND u.id = c.user_id
               AND u.is_active = true
               AND u.session_version = c.session_version
             RETURNING c.client_id, c.client_name, c.client_uri, c.user_id, c.redirect_uri,
                       c.code_challenge, c.resource, c.scopes, c.site_ids, c.session_version`,
            [codeHash],
        );

        const row = consumeRes.rows[0];
        if (!row) {
            const existing = await client.query<{ consumed_at: Date | null; grant_id: string | null }>(
                `SELECT consumed_at, grant_id FROM "OAuthAuthCode" WHERE code_hash = $1`,
                [codeHash],
            );
            const prev = existing.rows[0];
            await finishRejectedExchange(client, prev?.consumed_at ? prev.grant_id : null);
            return { ok: false, error: 'invalid_grant', errorDescription: 'Authorization code is invalid or expired' };
        }

        const bindingValid =
            row.client_id === input.clientId
            && row.redirect_uri === input.redirectUri
            && row.resource === input.resource
            && verifyPkceS256(input.codeVerifier, row.code_challenge);

        if (!bindingValid) {
            await client.query('COMMIT');
            return { ok: false, error: 'invalid_grant', errorDescription: 'Authorization code verification failed' };
        }

        const grantId = randomUUID();
        const maxExpiresAt = new Date(Date.now() + GRANT_MAX_TTL_SECONDS * 1000);

        await client.query(
            // Stamped with the consent's session_version: if a sign-out everywhere
            // races this exchange and misses the uncommitted grant, its tokens
            // still fail the version check on every use.
            `INSERT INTO "OAuthGrant" (id, user_id, client_id, client_name, client_uri, resource, scopes, max_expires_at, session_version)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
            [grantId, row.user_id, row.client_id, row.client_name, row.client_uri, row.resource, row.scopes, maxExpiresAt, row.session_version],
        );

        await client.query(
            `INSERT INTO "OAuthGrantSite" (grant_id, site_id)
             SELECT $1, unnest($2::text[])
             ON CONFLICT DO NOTHING`,
            [grantId, row.site_ids],
        );

        const { accessToken, refreshToken } = await issueTokenPair(client, grantId, maxExpiresAt);

        await client.query(
            `UPDATE "OAuthAuthCode" SET grant_id = $1 WHERE code_hash = $2`,
            [grantId, codeHash],
        );
        await client.query(
            `UPDATE "OAuthClient" SET last_used_at = now() WHERE client_id = $1`,
            [row.client_id],
        );

        await client.query('COMMIT');
        return {
            ok: true,
            accessToken,
            refreshToken,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
            scope: row.scopes.join(' '),
            grantId,
            clientId: row.client_id,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        if (membershipLost(err)) return { ok: false, error: 'invalid_grant', errorDescription: 'Home membership changed' };
        throw err;
    } finally {
        client.release();
    }
}

export async function rotateRefreshToken(input: {
    refreshToken: string;
    clientId: string;
    resources: readonly string[];
}): Promise<TokenExchangeResult> {
    if (!input.refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) {
        return { ok: false, error: 'invalid_grant', errorDescription: 'Invalid refresh token' };
    }
    const tokenHash = sha256Buffer(input.refreshToken);
    const client = await pool.connect();
    try {
        await client.query('BEGIN');
        const rotateRes = await client.query<{ grant_id: string }>(
            `UPDATE "OAuthToken"
             SET used_at = now()
             WHERE token_hash = $1
               AND kind = 'refresh'
               AND used_at IS NULL
               AND revoked_at IS NULL
               AND expires_at > now()
             RETURNING grant_id`,
            [tokenHash],
        );

        const rotated = rotateRes.rows[0];
        if (!rotated) {
            const existing = await client.query<{ grant_id: string; used_at: Date | null }>(
                `SELECT grant_id, used_at FROM "OAuthToken" WHERE token_hash = $1 AND kind = 'refresh'`,
                [tokenHash],
            );
            const prev = existing.rows[0];
            await finishRejectedExchange(client, prev?.used_at ? prev.grant_id : null);
            return { ok: false, error: 'invalid_grant', errorDescription: 'Refresh token is invalid or expired' };
        }

        const grantRes = await client.query<GrantRow>(
            `SELECT id, user_id, client_id, resource, scopes, max_expires_at, revoked_at, session_version
             FROM "OAuthGrant"
             WHERE id = $1 AND EXISTS (
                 SELECT 1 FROM "OAuthGrantSite" gs
                 JOIN "SiteMember" m ON m.site_id = gs.site_id AND m.user_id = "OAuthGrant".user_id
                 WHERE gs.grant_id = $1 ${mappedHomeGuard('m')}
             )`,
            [rotated.grant_id],
        );
        const grant = grantRes.rows[0];
        if (
            !grant
            || grant.revoked_at !== null
            || grant.max_expires_at.getTime() <= Date.now()
            || grant.client_id !== input.clientId
            || !input.resources.includes(grant.resource)
        ) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'invalid_grant', errorDescription: 'Refresh token grant is no longer valid' };
        }

        const userRes = await client.query<{ is_active: boolean; session_version: number }>(
            `SELECT is_active, session_version FROM "User" WHERE id = $1`,
            [grant.user_id],
        );
        const owner = userRes.rows[0];
        if (!owner?.is_active) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'invalid_grant', errorDescription: 'User account is inactive' };
        }
        if (owner.session_version !== grant.session_version) {
            await client.query('ROLLBACK');
            return { ok: false, error: 'invalid_grant', errorDescription: 'The user signed out everywhere; connect the app again' };
        }

        const { accessToken, refreshToken } = await issueTokenPair(client, grant.id, grant.max_expires_at);
        await client.query(
            `UPDATE "OAuthGrant"
             SET last_used_at = now()
             WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '15 minutes')`,
            [grant.id],
        );

        await client.query('COMMIT');
        return {
            ok: true,
            accessToken,
            refreshToken,
            expiresIn: ACCESS_TOKEN_TTL_SECONDS,
            scope: grant.scopes.join(' '),
            grantId: grant.id,
            clientId: grant.client_id,
        };
    } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
    } finally {
        client.release();
    }
}
