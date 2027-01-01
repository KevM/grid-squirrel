import { billingColumnSql } from './utility-service-billing';
import { mappedHomeGuard, readableMembersSql } from './home-membership-access';
import { PAUSED_SITE_IDS } from './history-archive/paused-alias';
import { memberLabel, type MemberIdentity } from './member-identity';
import { ActiveBatterySaverError, lockBatterySaverSites } from '@/features/battery-saver/server/battery-saver-guard';
import type { TeslaAppId } from './tesla-apps';
import { type TeslaConnectionState, isRefreshLeaseActive, requiresTeslaReconnect, TRANSIENT_BACKOFF_MS } from './tesla-refresh-outcome';

const DEAD_LEASE = `tesla_refresh_state = 'in_flight' AND refresh_lock_expires <= $6`;
import { cache } from 'react';
import { createHash, randomUUID } from 'node:crypto';
import { flushLogEvents, logEvent } from './observability';
import { pool, User, Site } from './db';
import { TeslaClient, isTeslaAuthError } from './tesla-client';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { normalizeFleetBaseUrl } from './tesla-region';
import { decryptToken, encryptToken, tokenFingerprint } from './token-crypto';

import type { PoolClient } from 'pg';
import { beginTransaction, tryRollback } from './pg-transaction';
import { isSessionLive, type SessionIdentity } from './session-revocation-repo';

export interface MemberConnectSession extends SessionIdentity {
    userId: string;
    sessionVersion: number;
}

export type AttachFirstTeslaLoginResult = 'saved' | 'stale_session' | 'ineligible' | 'subject-conflict';

const INVITE_FIRST_ATTACH_USER_PREDICATE = `
    u.is_active IS TRUE
    AND u.email_verified_at IS NOT NULL AND u.email IS NOT NULL
    AND u.tesla_subject IS NULL AND u.tesla_email IS NULL AND u.tesla_disconnected_at IS NULL
    AND NULLIF(u.refresh_token, '') IS NULL AND NULLIF(u.access_token, '') IS NULL
`;

const INVITE_FIRST_ATTACH_MEMBERSHIP_WHERE = `
    h.account_id = $1 AND h.basis = 'explicit'
    AND h.suspended_at IS NULL AND NOT EXISTS (
        SELECT FROM "HomeMembershipRemoval" r WHERE r.home_id = h.home_id AND r.account_id = h.account_id
    )
`;

interface TeslaCredentials {
    userId: string;
    /** The address Tesla supplied; stored as `tesla_email`, never as the confirmed `email`. */
    teslaEmail: string | null;
    accessToken: string;
    refreshToken: string;
    tokenExpiresAt: number;
    /** The account's regional Fleet host; unknown keeps the stored one. */
    fleetApiBaseUrl?: string | null;
    /**
     * The login's trusted Tesla subject (verified signature, or confirmed by
     * Fleet user info), or null when it has none.
     */
    teslaSubject?: string | null;
    /** The Tesla developer app this login went through; the row moves to it. */
    connectionClient: TeslaAppId;
}

/** Decrypt the token columns of a `User` row in place of the stored envelope. */
function decryptUserTokens<T extends { access_token?: string | null; refresh_token?: string | null }>(row: T, userId: string): T {
    if ('access_token' in row) row = { ...row, access_token: decryptToken(row.access_token, 'access_token', userId) };
    if ('refresh_token' in row) row = { ...row, refresh_token: decryptToken(row.refresh_token, 'refresh_token', userId) };
    return row;
}
import { siteMembershipEnabled } from './site-membership-flag';
import { siteAuthRestoredSql, siteConnectionUserSql } from './site-outage-sql';

export interface UserWithSites extends User {
    sites: Site[];
    has_trmnl_integration?: boolean;
}

export interface UserAuthState {
    isActive: boolean;
    sessionVersion: number;
    roles: string[];
    /** Account creation time (epoch seconds); null when unknown. */
    createdAtSeconds?: number | null;
}

/**
 * An account that never had a Tesla login: no refresh token, no Tesla subject or Tesla email, and no
 * sites. Only confirmed-email sign-up creates these; a Tesla account whose token was cleared still has
 * one of the Tesla identifiers and is verified as before.
 */
export function isNeverTeslaAccount(user: Pick<UserWithSites, 'sites' | 'tesla_subject' | 'tesla_email'> & { has_refresh_token?: boolean }): boolean {
    return !user.has_refresh_token && !user.tesla_subject && !user.tesla_email && (user.sites ?? []).length === 0;
}

interface VerificationState extends TeslaConnectionState {
    auth_version: string;
    auth_status: string | null;
    is_active: boolean | null;
}

type SiteGrant = TeslaConnectionState & {
    access_token: string;
    refresh_token: string;
    fleet_api_base_url: string | null;
    tesla_energy_site_id: string;
};
type GrantLookup = 'selected' | 'pinned' | 'command';

// m is the authorization boundary throughout this rollout. Both mappings
// share one account, grant and MVCC snapshot. A suspended member can still
// restore an existing hold, but cannot start a new command.
async function readSiteGrant<T extends SiteGrant>(lookup: GrantLookup, from: string, where: string, params: string[]) {
    const configured = process.env.SYSTEM_CONNECTION_READS;
    const mode = configured === 'shadow' || configured === 'system' ? configured : 'legacy';
    const query = (compare: boolean) => pool.query<T & { system_resource?: string | null; matches?: boolean }>(`
        SELECT u.access_token, u.refresh_token, ${lookup === 'selected' ? 'u.id as user_id,' : ''}
               m.tesla_energy_site_id, u.fleet_api_base_url, u.is_active, u.auth_status, u.tesla_refresh_state,
               u.refresh_lock_expires, u.tesla_refresh_retry_after
               ${compare ? `, c.resource_id AS system_resource,
                 (c.resource_id, c.access_suspended_at, c.commands_denied_at)
                 IS NOT DISTINCT FROM (m.tesla_energy_site_id, m.access_suspended_at, m.commands_denied_at) AS matches` : ''}
        ${from}
        ${compare ? `LEFT JOIN "SystemConnection" c
          ON c.energy_system_id = m.site_id AND c.account_id = m.user_id AND c.provider = 'tesla'` : ''}
        WHERE ${where}
    `, params);
    if (mode === 'legacy') return (await query(false)).rows[0] ?? null;

    // An older schema must not prevent a pending reserve restoration. Only
    // retry schema/permission errors, never a timeout or a Tesla request.
    const { rows } = await query(true).catch((error: unknown) => {
        if (!(error instanceof Error) || !('code' in error) ||
            !['42P01', '42703', '42501'].includes(String(error.code))) throw error;
        logEvent('warn', 'site.connection.unavailable', { mode, lookup });
        return query(false);
    });
    if (!rows.length) return null;
    const { system_resource, matches, ...grant } = rows[0];
    if (matches === undefined) return grant;
    if (!matches) {
        logEvent('warn', 'site.connection.mismatch', { mode, lookup });
    } else if (mode === 'shadow') {
        logEvent('info', 'site.connection.compared', { mode, lookup });
    } else if (mode === 'system' && system_resource != null) {
        grant.tesla_energy_site_id = system_resource;
    }
    return grant;
}

export class UserRepo {
    // === Queries ===
    async getTokens(userId: string): Promise<{ access_token: string, refresh_token: string, fleet_api_base_url: string | null } & TeslaConnectionState | null> {
        const res = await pool.query('SELECT access_token, refresh_token, fleet_api_base_url, is_active, auth_status, tesla_refresh_state, refresh_lock_expires, tesla_refresh_retry_after FROM "User" WHERE id = $1', [userId]);
        if (res.rows.length === 0) return null;
        return decryptUserTokens(res.rows[0], userId);
    }

    async getTokensForSite(siteId: string): Promise<(SiteGrant & { user_id: string }) | null> {
        const grant = await readSiteGrant<SiteGrant & { user_id: string }>('selected', `
            FROM "User" u
            JOIN "Site" s ON s.tesla_connection_user_id = u.id
            JOIN "SiteMember" m ON m.site_id = s.id AND m.user_id = u.id AND m.access_suspended_at IS NULL
        `, 's.id = $1', [siteId]);
        return grant && decryptUserTokens(grant, grant.user_id);
    }

    /** Fresh credentials and Tesla ID for one pinned member, even if the connection moved. */
    async getTokensForSiteMember(siteId: string, userId: string, forCommand = false): Promise<SiteGrant | null> {
        const grant = await readSiteGrant<SiteGrant>(forCommand ? 'command' : 'pinned',
            'FROM "SiteMember" m JOIN "User" u ON u.id = m.user_id',
            `m.site_id = $1 AND m.user_id = $2
              ${forCommand ? `AND m.access_suspended_at IS NULL ${mappedHomeGuard('m')} AND m.site_id NOT IN (${PAUSED_SITE_IDS})` : ''}`,
            [siteId, userId]);
        return grant && decryptUserTokens(grant, userId);
    }

    async isActive(userId: string): Promise<boolean> {
        const res = await pool.query('SELECT is_active FROM "User" WHERE id = $1', [userId]);
        return res.rows.length > 0 && res.rows[0].is_active === true;
    }

    /** Account settings must stay accessible even if Tesla credentials cannot be decrypted. */
    async getAccountDetails(userId: string) {
        const result = await pool.query<Pick<User,
            'id' | 'created_at' | 'email' | 'email_verified_at' | 'tesla_email' | 'connection_client' | 'tesla_disconnected_at'
        >>(`
            SELECT id, created_at, email, email_verified_at, tesla_email, connection_client, tesla_disconnected_at
            FROM "User" WHERE id = $1
        `, [userId]);
        return result.rows[0] ?? null;
    }

    async getConnectionClient(userId: string): Promise<string | null> {
        const result = await pool.query<{ connection_client: string }>(
            'SELECT connection_client FROM "User" WHERE id = $1', [userId]);
        return result.rows[0]?.connection_client ?? null;
    }

    /** Tesla connection metadata for reauthentication checks, without reading or decrypting credentials. */
    async getTeslaConnectionState(userId: string): Promise<(TeslaConnectionState & { has_refresh_token: boolean }) | null> {
        const res = await pool.query(`
            SELECT is_active, auth_status, tesla_refresh_state, refresh_lock_expires,
                   tesla_refresh_retry_after,
                   (refresh_token IS NOT NULL AND refresh_token <> '') AS has_refresh_token
            FROM "User" WHERE id = $1
        `, [userId]);
        return res.rows.length ? res.rows[0] as TeslaConnectionState & { has_refresh_token: boolean } : null;
    }

    /** The accounts gate's view of a user: Tesla connection metadata plus email and Tesla-login bindings. */
    async getGateState(userId: string): Promise<(TeslaConnectionState & {
        has_refresh_token: boolean;
        email_verified: boolean;
        has_tesla_subject: boolean;
    }) | null> {
        const res = await pool.query(`
            SELECT is_active, auth_status, tesla_refresh_state, refresh_lock_expires,
                   tesla_refresh_retry_after,
                   (refresh_token IS NOT NULL AND refresh_token <> '') AS has_refresh_token,
                   email_verified_at IS NOT NULL AS email_verified,
                   tesla_subject IS NOT NULL AS has_tesla_subject
            FROM "User" WHERE id = $1
        `, [userId]);
        return res.rows.length ? res.rows[0] as TeslaConnectionState & {
            has_refresh_token: boolean;
            email_verified: boolean;
            has_tesla_subject: boolean;
        } : null;
    }

    /**
     * Single-query auth state for per-request authorization. The DB is the
     * source of truth for active status, session_version (sign-out-everywhere),
     * and roles; the site_auth JWT is only a cache of these claims.
     */
    async getAuthState(userId: string): Promise<UserAuthState | null> {
        const res = await pool.query('SELECT is_active, session_version, roles, EXTRACT(EPOCH FROM created_at) AS created_at_seconds FROM "User" WHERE id = $1', [userId]);
        if (res.rows.length === 0) return null;
        const row = res.rows[0];
        return {
            isActive: row.is_active === true,
            sessionVersion: row.session_version ?? 0,
            roles: row.roles || [],
            createdAtSeconds: row.created_at_seconds == null ? null : Number(row.created_at_seconds)
        };
    }

    async getById(userId: string): Promise<User | null> {
        const res = await pool.query('SELECT * FROM "User" WHERE id = $1', [userId]);
        if (res.rows.length === 0) return null;
        return decryptUserTokens(res.rows[0] as User, userId);
    }

    /** The account whose Tesla-supplied email matches (`idx_user_tesla_email_lower` keeps it unique). */
    async getByTeslaEmail(email: string): Promise<User | null> {
        const res = await pool.query('SELECT * FROM "User" WHERE LOWER(tesla_email) = LOWER($1) ORDER BY id LIMIT 1', [email]);
        if (res.rows.length === 0) return null;
        const user = res.rows[0] as User;
        return decryptUserTokens(user, user.id);
    }

    /** The account that owns a confirmed email: `User.email` set and verified. */
    async getByConfirmedEmail(email: string): Promise<User | null> {
        const res = await pool.query(
            'SELECT * FROM "User" WHERE LOWER(email) = LOWER($1) AND email_verified_at IS NOT NULL ORDER BY id LIMIT 1',
            [email]);
        if (res.rows.length === 0) return null;
        const user = res.rows[0] as User;
        return decryptUserTokens(user, user.id);
    }

    /** The account bound to a Tesla subject (`User.tesla_subject`), if any. */
    async getByTeslaSubject(subject: string): Promise<User | null> {
        const res = await pool.query('SELECT * FROM "User" WHERE tesla_subject = $1', [subject]);
        if (res.rows.length === 0) return null;
        const user = res.rows[0] as User;
        return decryptUserTokens(user, user.id);
    }

    async getAllUsers(options: { includeTokens?: boolean } = {}): Promise<UserWithSites[]> {
        const tokenCols = options.includeTokens ? ', u.access_token, u.refresh_token' : '';
        const access = siteMembershipEnabled()
            ? 'EXISTS (SELECT 1 FROM "SiteMember" m WHERE m.site_id = s.id AND m.user_id = u.id)'
            : 's.user_id = u.id';
        // Fetch users and check for Trmnl integration in a single query using subquery (efficiently handles the join logic)
        const userRes = await pool.query(`
            SELECT u.id, COALESCE(u.email, u.tesla_email) AS email, u.tesla_email, u.tesla_subject, u.roles, u.is_active, u.auth_status, u.tesla_refresh_state, u.tesla_refresh_started_at, u.last_checked_at, u.auth_lost_at, u.auth_restored_at, u.created_at${tokenCols},
            (NULLIF(u.refresh_token, '') IS NOT NULL) AS has_refresh_token,
            EXISTS (
                SELECT 1
                FROM "TrmnlInstallation" ti
                JOIN "Site" s ON s.id = ti.site_id
                WHERE ${access}
            ) as has_trmnl_integration,
            (
                SELECT MAX(${latestStoredSampleSql('s.id')}) FROM "Site" s WHERE ${access}
            ) as last_data_import
            FROM "User" u
            ORDER BY last_data_import DESC NULLS LAST, u.is_active DESC
        `);
        const users = (userRes.rows as (User & { has_trmnl_integration: boolean; last_data_import: string | null; has_refresh_token: boolean })[])
            .map(user => decryptUserTokens(user, user.id));

        // Fetch all sites (optimization: fetch all and map in memory instead of N+1 queries)
        // We also strip tokens from Site results here
        const siteRes = await pool.query(siteMembershipEnabled()
            ? `SELECT s.id, m.user_id, s.name, s.utility, s.updated, s.installed, s.timezone, ${billingColumnSql('billing_start_day', 's')}, s.timezone_display_mode
               FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id`
            : `SELECT id, user_id, name, utility, updated, installed, timezone, ${billingColumnSql('billing_start_day')}, timezone_display_mode FROM "Site"`);
        const sites = siteRes.rows as Site[];

        // Map sites to users
        const usersWithSites: UserWithSites[] = users.map(user => {
            const userSites = sites.filter(s => s.user_id === user.id);
            return {
                ...user,
                sites: userSites,
                has_trmnl_integration: user.has_trmnl_integration,
                last_data_import: user.last_data_import
            };
        });

        return usersWithSites;
    }

    async rememberMemberName(userId: string, name: string): Promise<void> {
        await pool.query(
            'UPDATE "User" SET display_name = $2 WHERE id = $1 AND display_name IS DISTINCT FROM $2',
            [userId, name],
        );
    }

    /** Display names and masked addresses for the shared home. */
    async getSiteMemberEmails(siteId: string): Promise<string[]> {
        if (!siteMembershipEnabled()) return [];
        const { rows } = await pool.query<MemberIdentity>(`
            SELECT u.display_name AS name, COALESCE(u.email, u.tesla_email) AS email
            FROM "User" u
            JOIN ${readableMembersSql()} m ON m.user_id = u.id
            WHERE m.site_id = $1 AND m.access_suspended_at IS NULL AND u.is_active
            ORDER BY lower(COALESCE(u.email, u.tesla_email)), u.id
        `, [siteId]);
        return rows.map(memberLabel);
    }

    // === Commands ===
    /** Invalidate the refresh attempt atomically while keeping the Tesla identity bound. */
    async disconnectTesla(userId: string): Promise<'disconnected' | 'already_disconnected' | 'battery_saver_active'> {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const connected = await client.query(`
                SELECT id FROM "User" WHERE id = $1
                AND (refresh_token IS NOT NULL OR access_token IS NOT NULL) FOR UPDATE
            `, [userId]);
            if (!connected.rowCount) {
                await client.query('COMMIT');
                return 'already_disconnected';
            }
            await lockBatterySaverSites(client, userId, [], siteMembershipEnabled());
            await client.query(`
                UPDATE "User" SET
                    access_token = NULL, refresh_token = NULL, refresh_token_fp = NULL, token_expires_at = NULL,
                    auth_status = 'revoked', tesla_refresh_state = 'reconnect_required',
                    tesla_refresh_attempt_id = NULL, is_refreshing = 0, refresh_lock_expires = 0,
                    tesla_credential_generation = tesla_credential_generation + 1,
                    tesla_disconnected_at = now()
                WHERE id = $1
            `, [userId]);
            await client.query('COMMIT');
            return 'disconnected';
        } catch (error) {
            await client.query('ROLLBACK');
            if (error instanceof ActiveBatterySaverError) return 'battery_saver_active';
            throw error;
        } finally {
            client.release();
        }
    }

    /**
     * "Sign out everywhere": end every session and every connection, in one
     * statement so nothing is left half signed out.
     * - Bumps session_version: site_auth JWTs whose embedded sv trails it are
     *   blocked on each request and refused refresh, and pending OAuth
     *   authorization codes (stamped with the old version) stop redeeming.
     * - Expires pending email changes and passkey registrations so they cannot
     *   be completed after signing back in.
     * - Revokes every connection (OAuth grant): connected AI apps with their
     *   access and refresh tokens, and integration tokens, so MCP calls and
     *   integration polls fail at once.
     * Re-authenticating issues a session stamped with the new version; apps
     * must be connected again and integration tokens created again.
     */
    async signOutEverywhere(userId: string): Promise<{ disconnectedApps: number }> {
        const res = await pool.query<{ revoked_grants: number }>(`
            WITH bumped AS (
                UPDATE "User" SET session_version = session_version + 1
                WHERE id = $1
                RETURNING id
            ), expired_email_changes AS (
                UPDATE "EmailChallenge" SET expires_at = now()
                WHERE user_id IN (SELECT id FROM bumped) AND purpose = 'email_change'
                    AND consumed_at IS NULL AND expires_at > now()
            ), expired_registrations AS (
                UPDATE "WebAuthnChallenge" SET expires_at = now()
                WHERE user_id IN (SELECT id FROM bumped) AND purpose = 'register'
                    AND consumed_at IS NULL AND expires_at > now()
            ), grants AS (
                UPDATE "OAuthGrant" SET revoked_at = now()
                WHERE user_id IN (SELECT id FROM bumped) AND revoked_at IS NULL
                RETURNING id
            ), tokens AS (
                UPDATE "OAuthToken" SET revoked_at = COALESCE(revoked_at, now())
                WHERE grant_id IN (SELECT id FROM grants)
                RETURNING 1
            )
            SELECT (SELECT count(*) FROM grants)::int AS revoked_grants
        `, [userId]);
        return { disconnectedApps: res.rows[0]?.revoked_grants ?? 0 };
    }

    async updateUserStatus(userId: string, authStatus: string, isActive: boolean) {
        await pool.query(
            'UPDATE "User" SET auth_status = $1, is_active = $2, last_checked_at = NOW() WHERE id = $3',
            [authStatus, isActive, userId]
        );
    }

    /**
     * When the site owner's Tesla access last came back after an outage
     * (`auth_restored_at`, stamped by the `stamp_user_auth_outage` trigger), or null.
     */
    async getAuthRestoredAtForSite(siteId: string): Promise<Date | null> {
        const { rows } = await pool.query<{ auth_restored_at: Date | null }>(
            `SELECT ${siteAuthRestoredSql()} AS auth_restored_at FROM "Site" s
             LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()} WHERE s.id = $1`,
            [siteId]
        );
        return rows[0]?.auth_restored_at ?? null;
    }

    async updateLastChecked(userId: string) {
        await pool.query(
            'UPDATE "User" SET last_checked_at = NOW() WHERE id = $1',
            [userId]
        );
    }

    /** Pre-check before calling Tesla Fleet so ineligible non-empty accounts refuse without a product lookup.
     * `attachFirstTeslaLogin` rechecks every predicate and the live session under row locks. */
    async canAttachFirstTeslaLogin(userId: string): Promise<boolean> {
        const { rows } = await pool.query<{ eligible: boolean }>(`
            SELECT EXISTS (
                SELECT 1 FROM "User" u
                WHERE u.id = $1 AND ${INVITE_FIRST_ATTACH_USER_PREDICATE}
                  AND EXISTS (SELECT 1 FROM "HomeMembership" h WHERE ${INVITE_FIRST_ATTACH_MEMBERSHIP_WHERE})
            ) AS eligible
        `, [userId]);
        return rows[0]?.eligible === true;
    }

    /** A first login for an invited account must never create a replacement account.
     * Lock it before the membership check so a concurrent fold or sign-out wins cleanly. */
    async attachFirstTeslaLogin(params: TeslaCredentials, session: MemberConnectSession): Promise<AttachFirstTeslaLoginResult> {
        if (!params.teslaSubject || params.userId !== session.userId) return 'ineligible';
        const client = await pool.connect();
        let discard = false;
        let restored: { generation: number; isActive: boolean } | null = null;
        try {
            await beginTransaction(client);
            const account = await client.query<{ session_version: number; eligible: boolean }>(`
                SELECT u.session_version, (${INVITE_FIRST_ATTACH_USER_PREDICATE}) AS eligible
                FROM "User" u WHERE u.id = $1 FOR UPDATE
            `, [params.userId]);
            const row = account.rows[0];
            if (!row) {
                await client.query('ROLLBACK');
                return 'ineligible';
            }
            if (row.session_version !== session.sessionVersion || !await isSessionLive(session, client)) {
                await client.query('ROLLBACK');
                return 'stale_session';
            }
            if (!row.eligible) {
                await client.query('ROLLBACK');
                return 'ineligible';
            }
            const invited = await client.query(`
                SELECT 1 FROM "HomeMembership" h
                WHERE ${INVITE_FIRST_ATTACH_MEMBERSHIP_WHERE}
                LIMIT 1 FOR UPDATE OF h
            `, [params.userId]);
            if (!invited.rowCount) {
                await client.query('ROLLBACK');
                return 'ineligible';
            }
            const saved = await this.saveTeslaCredentials(params, client);
            if (saved.status !== 'saved') {
                await client.query('ROLLBACK');
                return saved.status;
            }
            await client.query('COMMIT');
            restored = { generation: saved.generation, isActive: saved.isActive };
        } catch (error) {
            discard = !(await tryRollback(client));
            throw error;
        } finally {
            client.release(discard);
        }
        if (restored) this.logCredentialsRestored(params.userId, restored.generation, restored.isActive);
        return 'saved';
    }

    async upsertOnTeslaAuth(params: TeslaCredentials): Promise<'saved' | 'subject-conflict'> {
        const saved = await this.saveTeslaCredentials(params, pool);
        if (saved.status !== 'saved') return saved.status;
        this.logCredentialsRestored(params.userId, saved.generation, saved.isActive);
        return 'saved';
    }

    private logCredentialsRestored(userId: string, generation: number, isActive: boolean): void {
        logEvent('info', 'tesla.connection.credentials-restored', {
            accountId: createHash('sha256').update(userId).digest('hex').slice(0, 16),
            generationId: createHash('sha256').update(`${userId}:${generation}`).digest('hex').slice(0, 16),
            toState: 'ready', persisted: true, source: 'oauth-login', accountEligible: isActive,
        });
        flushLogEvents();
    }

    private async saveTeslaCredentials(
        params: TeslaCredentials,
        db: Pick<PoolClient, 'query'>,
    ): Promise<{ status: 'saved'; generation: number; isActive: boolean } | { status: 'subject-conflict' }> {
        // The subject binding is checked and written in this one statement: an
        // unbound row takes the login's subject, a bound row accepts only that
        // subject, and a login without a trusted subject can only insert a new
        // row, never update an existing one (bound or not). A refused update
        // returns no row and changes nothing.
        const saved = await db.query<{ tesla_credential_generation: number; is_active: boolean }>(`
            INSERT INTO "User" (id, tesla_email, access_token, refresh_token, token_expires_at, auth_status, is_active, fleet_api_base_url, refresh_token_fp, tesla_subject, connection_client)
            VALUES ($1, $2, $3, $4, $5, 'active', true, $6, $7, $8, $9)
            ON CONFLICT (id) DO UPDATE SET
                access_token = EXCLUDED.access_token,
                refresh_token = EXCLUDED.refresh_token,
                token_expires_at = EXCLUDED.token_expires_at,
                refresh_token_fp = EXCLUDED.refresh_token_fp,
                tesla_email = COALESCE(EXCLUDED.tesla_email, "User".tesla_email),
                email = CASE WHEN "User".email_verified_at IS NULL THEN NULL ELSE "User".email END,
                fleet_api_base_url = COALESCE(EXCLUDED.fleet_api_base_url, "User".fleet_api_base_url),
                tesla_subject = COALESCE("User".tesla_subject, EXCLUDED.tesla_subject),
                connection_client = EXCLUDED.connection_client,
                tesla_disconnected_at = NULL,
                auth_status = 'active',
                tesla_credential_generation = "User".tesla_credential_generation + 1,
                tesla_refresh_state = 'ready', tesla_refresh_attempt_id = NULL,
                tesla_refresh_retry_after = 0, is_refreshing = 0, refresh_lock_expires = 0
            WHERE EXCLUDED.tesla_subject IS NOT NULL
              AND ("User".tesla_subject IS NULL OR "User".tesla_subject = EXCLUDED.tesla_subject)
            RETURNING tesla_credential_generation, is_active
        `, [params.userId, params.teslaEmail,
            encryptToken(params.accessToken, 'access_token', params.userId),
            encryptToken(params.refreshToken, 'refresh_token', params.userId),
            params.tokenExpiresAt, normalizeFleetBaseUrl(params.fleetApiBaseUrl),
            tokenFingerprint(params.refreshToken), params.teslaSubject ?? null, params.connectionClient]);
        const row = saved?.rows[0];
        if (!row) return { status: 'subject-conflict' };
        return { status: 'saved', generation: row.tesla_credential_generation, isActive: row.is_active };
    }

    /** Record the account's regional Fleet host. Only allowlisted Tesla hosts are stored. */
    async setFleetApiBaseUrl(userId: string, baseUrl: string): Promise<void> {
        const normalized = normalizeFleetBaseUrl(baseUrl);
        if (!normalized) {
            console.warn('[UserRepo] Refusing to store unrecognized Fleet API host for user', userId);
            return;
        }
        await pool.query('UPDATE "User" SET fleet_api_base_url = $1 WHERE id = $2', [normalized, userId]);
    }

    async updateTokens(userId: string, accessToken: string, refreshToken: string): Promise<void> {
        await pool.query(
            'UPDATE "User" SET access_token = $1, refresh_token = $2, refresh_token_fp = $4, token_expires_at = NULL WHERE id = $3',
            [encryptToken(accessToken, 'access_token', userId), encryptToken(refreshToken, 'refresh_token', userId), userId, tokenFingerprint(refreshToken)]
        );
    }

    async verifyUserStatus(
        user: Pick<User, 'id' | 'auth_status' | 'is_active' | 'last_checked_at'> & { sites?: Pick<Site, 'id'>[] },
        deps?: { createClient?: (siteId: string) => Promise<Pick<TeslaClient, 'getLiveStatus'> | null> }
    ): Promise<{ status: string; error?: string }> {
        const started = Date.now();
        const verificationId = randomUUID();
        let siteId: string | undefined;
        let phase: 'auth-snapshot' | 'site-lookup' | 'client-construction' | 'live-status' | 'status-write' = 'auth-snapshot';
        // These are the batch-selection snapshot, not a fresh read of auth state.
        const snapshot = {
            accountId: createHash('sha256').update(user.id).digest('hex').slice(0, 16),
            siteIds: user.sites?.map(site => site.id),
            selectedAuthStatus: user.auth_status ?? null,
            selectedIsActive: user.is_active ?? null,
            selectedLastCheckedAt: user.last_checked_at
                ? new Date(user.last_checked_at).toISOString() : null,
        };
        logEvent('info', 'tesla.user-verification.started', { verificationId, ...snapshot });
        const finish = (outcome: string, reason: string, error?: unknown, errorMessage?: string) => {
            logEvent(outcome === 'revoked' || outcome === 'error' ? 'warn' : 'info',
                'tesla.user-verification.completed', {
                    verificationId, siteId, ...snapshot, outcome, reason,
                    durationMs: Date.now() - started, ...(error ? { error } : {}),
                });
            flushLogEvents();
            return { status: outcome, ...(errorMessage ? { error: errorMessage } : {}) };
        };
        try {
            // xmin identifies this row version, not just its current status.
            // A login, refresh, revocation, or session-version bump during the
            // network check must supersede every eventual verification write.
            // No transaction/row lock is held across a Tesla request.
            const membershipAccess = siteMembershipEnabled();
            const legacyOwner = `FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
                AND m.user_id = s.user_id AND m.access_suspended_at IS NULL`;
            const siteAccess = membershipAccess
                ? 'EXISTS (SELECT 1 FROM "SiteMember" WHERE site_id = $5 AND user_id = $3 AND access_suspended_at IS NULL)'
                : `EXISTS (SELECT 1 ${legacyOwner} WHERE s.id = $5 AND s.user_id = $3)`;
            const anySite = membershipAccess
                ? 'EXISTS (SELECT 1 FROM "SiteMember" WHERE user_id = $3 AND access_suspended_at IS NULL)'
                : `EXISTS (SELECT 1 ${legacyOwner} WHERE s.user_id = $3)`;
            const initial = await pool.query<VerificationState>(
                'SELECT xmin::text AS auth_version, auth_status, is_active, tesla_refresh_state, refresh_lock_expires FROM "User" WHERE id = $1', [user.id],
            );
            const authVersion = initial.rows[0]?.auth_version;
            if (!initial.rows.length) return finish('missing', 'account-missing');
            if (!authVersion) throw new Error('Account verification snapshot did not include a row version');

            if (initial.rows[0].is_active === false) return finish('inactive', 'account-ineligible');
            if (requiresTeslaReconnect(initial.rows[0]) || isRefreshLeaseActive(initial.rows[0])) {
                return finish('reconnect_required', 'exchange-state-blocked');
            }

            const commitStatus = async (outcome: string, reason: string, error?: unknown, errorMessage?: string) => {
                phase = 'status-write';
                const updated = await pool.query(`
                    UPDATE "User" SET auth_status = $1, is_active = $2, last_checked_at = NOW(),
                        -- A dead refresh worker's lease is released here too, as
                        -- the refresh waiter would (floor counted from expiry):
                        -- a still-valid access token never reaches that waiter.
                        is_refreshing = CASE WHEN ${DEAD_LEASE} THEN 0 ELSE is_refreshing END,
                        tesla_refresh_retry_after = CASE WHEN ${DEAD_LEASE} THEN refresh_lock_expires + $7 ELSE tesla_refresh_retry_after END,
                        refresh_lock_expires = CASE WHEN ${DEAD_LEASE} THEN 0 ELSE refresh_lock_expires END,
                        tesla_refresh_state = CASE WHEN ${DEAD_LEASE} THEN 'ready' ELSE tesla_refresh_state END
                    WHERE id = $3 AND xmin::text = $4
                      AND ($5::text IS NULL OR ${siteAccess})
                      AND ($1 <> 'no_sites' OR NOT ${anySite})
                `, [outcome, initial.rows[0].is_active, user.id, authVersion, siteId ?? null, Date.now(), TRANSIENT_BACKOFF_MS]);
                if (updated.rowCount) return finish(outcome, reason, error, errorMessage);

                const current = await pool.query<Pick<VerificationState, 'auth_status' | 'is_active'>>(
                    'SELECT auth_status, is_active FROM "User" WHERE id = $1', [user.id],
                );
                const latest = current.rows[0];
                logEvent('info', 'tesla.user-verification.superseded', {
                    verificationId, siteId, accountId: snapshot.accountId, attemptedOutcome: outcome,
                    currentAuthStatus: latest?.auth_status ?? null,
                    currentIsActive: latest?.is_active ?? null,
                });
                // Report the retained state, without returning an obsolete
                // error alongside a successful newer login. The skipped write
                // deliberately leaves last_checked_at unchanged for a retry.
                const retainedStatus = !latest ? 'missing'
                    : latest.auth_status === 'active' && latest.is_active !== true ? 'inactive'
                    : latest.auth_status ?? (latest.is_active === true ? 'active' : 'inactive');
                return finish(retainedStatus, 'auth-state-changed');
            };

            // Get user's sites to test with
            phase = 'site-lookup';
            const sitesRes = await pool.query(membershipAccess
                ? 'SELECT site_id AS id FROM "SiteMember" WHERE user_id = $1 AND access_suspended_at IS NULL ORDER BY site_id LIMIT 1'
                : `SELECT id ${legacyOwner} WHERE s.user_id = $1 ORDER BY s.id LIMIT 1`, [user.id]);
            if (sitesRes.rows.length === 0) {
                // No sites - can't verify credentials
                return await commitStatus('no_sites', 'no-linked-site');
            }
            siteId = sitesRes.rows[0].id as string;
            logEvent('info', 'tesla.user-verification.checking', { verificationId, siteId, ...snapshot });
            flushLogEvents();

            // Build the client through the site factory: it re-reads tokens fresh
            // from the DB at call time and wires the cross-instance locked refresh
            // handler. Verifying with tokens bulk-read minutes earlier and a raw
            // unlocked refresh can burn a rotated refresh token (invalid_grant)
            // and falsely revoke a healthy user.
            let createClient = deps?.createClient;
            if (!createClient) {
                const { createTeslaClientForSiteMember } = await import('./tesla-client-factory');
                // In rollback the connection may still point at a different member.
                createClient = id => createTeslaClientForSiteMember(id, user.id);
            }
            phase = 'client-construction';
            const client = await createClient(siteId);
            if (!client) {
                return await commitStatus('no_token', 'no-credentials');
            }

            try {
                phase = 'live-status';
                await client.getLiveStatus(siteId);
            } catch (err: unknown) {
                console.error(`[UserRepo] Error checking user ${user.id}:`, err);
                const errorMsg = err instanceof Error ? err.message : String(err);

                if (isTeslaAuthError(err)) {
                    return await commitStatus('error', 'fleet-access-rejected', err, errorMsg);
                }

                // Transient failure (Tesla 5xx, network, exhausted 429 retries):
                // record it but do NOT deactivate — is_active=false blocks every
                // authenticated route and JWT refresh, locking the user out over
                // a blip. auth_status='error' keeps the user in the cron's
                // "troubled" bucket so it re-verifies next run.
                return await commitStatus('error', 'transient-failure', err, errorMsg);
            }
            return await commitStatus('active', 'live-status-succeeded');
        } catch (error) {
            // Includes site lookup, client construction, and failed status writes.
            // A start without a completion also exposes platform termination.
            logEvent('error', 'tesla.user-verification.failed', {
                verificationId, siteId, ...snapshot, phase, reason: 'verification-interrupted',
                durationMs: Date.now() - started, error,
            });
            flushLogEvents();
            throw error;
        }
    }

    async verifyAllUserStatuses(deadlineMs = Infinity) {
        const users = await this.getAllUsers();
        logEvent('info', 'tesla.user-verification.batch-started', { userCount: users.length });
        let activeCount = 0;
        let inactiveCount = 0;
        let errorCount = 0;
        let skipCount = 0;
        let awaitingReconnect = 0;

        const staleThreshold = new Date(Date.now() - 24 * 60 * 60 * 1000);

        for (const user of users) {
            if (Date.now() >= deadlineMs - 5_000) break;
            // An email-only account never signed in to Tesla: nothing to verify, and it must not
            // be marked no_sites. Token-cleared Tesla accounts keep the handling below.
            if (isNeverTeslaAccount(user)) {
                skipCount++;
                continue;
            }
            // Only a new Tesla login changes these accounts, and verifyUserStatus would return
            // without a Tesla call or a write. Checking them anyway cost two events, an Axiom flush
            // and the pause below each: 71 such accounts made most of the run's time and events.
            if (user.is_active === false || requiresTeslaReconnect(user)) {
                if (user.is_active !== false) awaitingReconnect++;
                inactiveCount++;
                continue;
            }
            // Optimization: Skip if checked recently AND active
            const lastChecked = user.last_checked_at ? new Date(user.last_checked_at) : null;
            const isStale = !lastChecked || lastChecked < staleThreshold;
            const isTroubled = user.auth_status !== 'active' || !user.is_active;

            if (!isStale && !isTroubled) {
                skipCount++;
                logEvent('info', 'tesla.user-verification.skipped', {
                    siteIds: user.sites.map(site => site.id),
                    reason: 'recently-checked-active', selectedAuthStatus: user.auth_status,
                    selectedIsActive: user.is_active, selectedLastCheckedAt: lastChecked?.toISOString(),
                });
                activeCount++; // Still considered active
                continue;
            }

            const result = await this.verifyUserStatus(user);
            if (result.status === 'active') {
                activeCount++;
            } else if (result.status === 'error') {
                // Transient failure: user stays active; re-verified next run.
                errorCount++;
            } else {
                inactiveCount++;
            }
            // Brief pause to be nice to API
            await new Promise(r => setTimeout(r, 200));
        }

        console.log(`[UserRepo] verifyAllUserStatuses: total=${users.length}, skipped=${skipCount}, active=${activeCount}, inactive=${inactiveCount}, awaitingReconnect=${awaitingReconnect}, errors=${errorCount}`);

        return {
            total: users.length,
            skipped: skipCount,
            active: activeCount,
            /** Includes `awaitingReconnect` and inactive accounts, which are not checked. */
            inactive: inactiveCount,
            errors: errorCount,
            awaitingReconnect,
        };
    }
}

// Backwards-compat thin wrapper — required because callers used this from
// import-time React Server Component context. The wrapper for `isUserActive`
// preserves React's per-request cache identity.
export const isUserActive = cache(async (userId: string): Promise<boolean> => {
    const repo = new UserRepo();
    return repo.isActive(userId);
});

