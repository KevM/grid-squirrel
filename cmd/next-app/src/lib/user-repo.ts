import * as login from './accounts/tesla-login';
import * as grants from './tesla-grant-queries';
import { decryptUserTokens } from './tesla-credential-storage';
import { billingColumnSql } from './utility-service-billing';
import { readableMembersSql } from './home-membership-access';
import { memberLabel, type MemberIdentity } from './member-identity';
import { ActiveBatterySaverError, lockBatterySaverSites } from '@/features/battery-saver/server/battery-saver-guard';
import { type TeslaConnectionState } from './tesla-refresh-outcome';
import { cache } from 'react';
import { pool, User, Site } from './db';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { normalizeFleetBaseUrl } from './tesla-region';
import { siteMembershipEnabled } from './site-membership-flag';
import { siteAuthRestoredSql, siteConnectionUserSql } from './site-outage-sql';

export type { MemberConnectSession, AttachFirstTeslaLoginResult } from './accounts/tesla-login';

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

export class UserRepo {
    // === Queries ===
    getTokens(userId: string) {
        return grants.getTokens(userId);
    }

    getTokensForSite(siteId: string) {
        return grants.getTokensForSite(siteId);
    }

    getTokensForSiteMember(siteId: string, userId: string, forCommand = false) {
        return grants.getTokensForSiteMember(siteId, userId, forCommand);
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

    canAttachFirstTeslaLogin(userId: string) {
        return login.canAttachFirstTeslaLogin(userId);
    }

    attachFirstTeslaLogin(params: login.TeslaCredentials, session: login.MemberConnectSession) {
        return login.attachFirstTeslaLogin(params, session);
    }

    upsertOnTeslaAuth(params: login.TeslaCredentials) {
        return login.upsertOnTeslaAuth(params);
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
}

// Backwards-compat thin wrapper — required because callers used this from
// import-time React Server Component context. The wrapper for `isUserActive`
// preserves React's per-request cache identity.
export const isUserActive = cache(async (userId: string): Promise<boolean> => {
    const repo = new UserRepo();
    return repo.isActive(userId);
});
