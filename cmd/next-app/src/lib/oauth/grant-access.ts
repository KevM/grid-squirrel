import { mappedHomeGuard } from '../home-membership-access';
import { PAUSED_SITE_IDS } from '../history-archive/paused-alias';
import { pool } from '../db';
import { siteMembershipEnabled } from '../site-membership-flag';
import {
    ACCESS_TOKEN_PREFIX,
    INTEGRATION_TOKEN_PREFIX,
    type GrantKind,
    type OAuthAccessContext,
    type OAuthScope,
} from './types';
import { sha256Buffer } from './grant-storage';

const BEARER_TOKEN_PREFIX = { access: ACCESS_TOKEN_PREFIX, integration: INTEGRATION_TOKEN_PREFIX } as const;
/** Each token kind belongs to one grant kind, so an app token can never ride a token grant or the reverse. */
const GRANT_KIND_FOR_TOKEN = { access: 'app', integration: 'token' } as const satisfies Record<string, GrantKind>;

/**
 * The one bearer check for every grant: an MCP access token (kind 'access')
 * or an integration token (kind 'integration'), each only on its own resource.
 */
export async function authenticateGrantToken(
    authorization: string | null,
    expected: { kind: 'access' | 'integration'; resource: string | readonly string[] },
): Promise<OAuthAccessContext | null> {
    if (!authorization) return null;
    const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
    if (!match) return null;
    const rawToken = match[1];
    if (!rawToken || !rawToken.startsWith(BEARER_TOKEN_PREFIX[expected.kind])) return null;

    const tokenHash = sha256Buffer(rawToken);
    const grantRes = await pool.query<{
        grant_id: string;
        user_id: string;
        client_id: string;
        client_name: string;
        scopes: OAuthScope[];
    }>(
        `SELECT g.id AS grant_id, g.user_id, g.client_id, g.client_name, g.scopes
         FROM "OAuthToken" t
         INNER JOIN "OAuthGrant" g ON g.id = t.grant_id
         INNER JOIN "User" u ON u.id = g.user_id
         WHERE t.token_hash = $1
           AND t.kind = $3
           AND g.kind = $4
           AND t.revoked_at IS NULL
           AND t.expires_at > now()
           AND g.revoked_at IS NULL
           AND g.max_expires_at > now()
           AND g.resource = ANY($2::text[])
           AND u.is_active = true
           AND g.session_version = u.session_version`,
        [tokenHash, [expected.resource].flat(), expected.kind, GRANT_KIND_FOR_TOKEN[expected.kind]],
    );

    const grant = grantRes.rows[0];
    if (!grant) return null;

    const siteSql = siteMembershipEnabled()
        ? `SELECT gs.site_id
           FROM "OAuthGrantSite" gs
           INNER JOIN "SiteMember" sm ON sm.site_id = gs.site_id AND sm.user_id = $2 AND sm.access_suspended_at IS NULL ${mappedHomeGuard('sm')}
           WHERE gs.grant_id = $1 AND gs.site_id NOT IN (${PAUSED_SITE_IDS})`
        : `SELECT gs.site_id
           FROM "OAuthGrantSite" gs
           INNER JOIN "Site" s ON s.id = gs.site_id AND s.user_id = $2 AND NOT EXISTS (SELECT 1 FROM "SiteMember" blocked WHERE blocked.site_id = gs.site_id AND blocked.user_id = $2 AND blocked.access_suspended_at IS NOT NULL)
           WHERE gs.grant_id = $1 AND gs.site_id NOT IN (${PAUSED_SITE_IDS})`;

    const siteRes = await pool.query<{ site_id: string }>(siteSql, [grant.grant_id, grant.user_id]);
    const authorizedSiteIds = siteRes.rows.map(r => r.site_id);
    if (authorizedSiteIds.length === 0) return null;

    await pool.query(
        `UPDATE "OAuthGrant"
         SET last_used_at = now()
         WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '15 minutes')`,
        [grant.grant_id],
    );

    return {
        grantId: grant.grant_id,
        userId: grant.user_id,
        clientId: grant.client_id,
        clientName: grant.client_name,
        scopes: grant.scopes,
        authorizedSiteIds,
    };
}
