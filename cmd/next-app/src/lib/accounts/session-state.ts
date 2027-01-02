import { cache } from 'react';
import { pool } from '../db';

export interface UserAuthState {
    isActive: boolean;
    sessionVersion: number;
    roles: string[];
    /** Account creation time (epoch seconds); null when unknown. */
    createdAtSeconds?: number | null;
}

export async function isActive(userId: string): Promise<boolean> {
    const res = await pool.query('SELECT is_active FROM "User" WHERE id = $1', [userId]);
    return res.rows.length > 0 && res.rows[0].is_active === true;
}

/**
 * Single-query auth state for per-request authorization. The DB is the
 * source of truth for active status, session_version (sign-out-everywhere),
 * and roles; the site_auth JWT is only a cache of these claims.
 */
export async function getAuthState(userId: string): Promise<UserAuthState | null> {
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
export async function signOutEverywhere(userId: string): Promise<{ disconnectedApps: number }> {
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

// Keep one cached function identity across server component imports.
export const isUserActive = cache(isActive);
