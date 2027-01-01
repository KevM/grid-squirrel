import type { PoolClient } from 'pg';
import { pool } from '../db';
import { flushLogEvents, logEvent } from '../observability';
import { beginTransaction, tryRollback } from '../pg-transaction';
import { isSessionLive, type SessionIdentity } from '../session-revocation-repo';
import type { TeslaAppId } from '../tesla-apps';
import { credentialId, encodeCredentials } from '../tesla-credential-storage';
import { normalizeFleetBaseUrl } from '../tesla-region';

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

export interface TeslaCredentials {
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

/** Pre-check before calling Tesla Fleet so ineligible non-empty accounts refuse without a product lookup.
 * `attachFirstTeslaLogin` rechecks every predicate and the live session under row locks. */
export async function canAttachFirstTeslaLogin(userId: string): Promise<boolean> {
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
export async function attachFirstTeslaLogin(params: TeslaCredentials, session: MemberConnectSession): Promise<AttachFirstTeslaLoginResult> {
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
        const saved = await saveTeslaCredentials(params, client);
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
    if (restored) logCredentialsRestored(params.userId, restored.generation, restored.isActive);
    return 'saved';
}

export async function upsertOnTeslaAuth(params: TeslaCredentials): Promise<'saved' | 'subject-conflict'> {
    const saved = await saveTeslaCredentials(params, pool);
    if (saved.status !== 'saved') return saved.status;
    logCredentialsRestored(params.userId, saved.generation, saved.isActive);
    return 'saved';
}

function logCredentialsRestored(userId: string, generation: number, isActive: boolean): void {
    logEvent('info', 'tesla.connection.credentials-restored', {
        accountId: credentialId(userId),
        generationId: credentialId(`${userId}:${generation}`),
        toState: 'ready', persisted: true, source: 'oauth-login', accountEligible: isActive,
    });
    flushLogEvents();
}

async function saveTeslaCredentials(
    params: TeslaCredentials,
    db: Pick<PoolClient, 'query'>,
): Promise<{ status: 'saved'; generation: number; isActive: boolean } | { status: 'subject-conflict' }> {
    // The subject binding is checked and written in this one statement: an
    // unbound row takes the login's subject, a bound row accepts only that
    // subject, and a login without a trusted subject can only insert a new
    // row, never update an existing one (bound or not). A refused update
    // returns no row and changes nothing.
    const { encryptedAccess, encryptedRefresh, fingerprint } = encodeCredentials(params.userId, params.accessToken, params.refreshToken);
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
        encryptedAccess, encryptedRefresh,
        params.tokenExpiresAt, normalizeFleetBaseUrl(params.fleetApiBaseUrl),
        fingerprint, params.teslaSubject ?? null, params.connectionClient]);
    const row = saved?.rows[0];
    if (!row) return { status: 'subject-conflict' };
    return { status: 'saved', generation: row.tesla_credential_generation, isActive: row.is_active };
}
