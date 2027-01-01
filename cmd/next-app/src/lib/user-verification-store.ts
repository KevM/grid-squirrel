import { pool } from './db';
import { siteMembershipEnabled } from './site-membership-flag';
import { type TeslaConnectionState, TRANSIENT_BACKOFF_MS } from './tesla-refresh-outcome';

const DEAD_LEASE = `tesla_refresh_state = 'in_flight' AND refresh_lock_expires <= $6`;

interface VerificationState extends TeslaConnectionState {
    auth_version: string;
    auth_status: string | null;
    is_active: boolean | null;
}

// Choose the membership model once per probe. Never hold a lock across a Fleet call.
export function verificationStore(userId: string) {
    const membershipAccess = siteMembershipEnabled();
    const legacyOwner = `FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id
        AND m.user_id = s.user_id AND m.access_suspended_at IS NULL`;
    const siteAccess = membershipAccess
        ? 'EXISTS (SELECT 1 FROM "SiteMember" WHERE site_id = $5 AND user_id = $3 AND access_suspended_at IS NULL)'
        : `EXISTS (SELECT 1 ${legacyOwner} WHERE s.id = $5 AND s.user_id = $3)`;
    const anySite = membershipAccess
        ? 'EXISTS (SELECT 1 FROM "SiteMember" WHERE user_id = $3 AND access_suspended_at IS NULL)'
        : `EXISTS (SELECT 1 ${legacyOwner} WHERE s.user_id = $3)`;

    async function snapshot() {
        const initial = await pool.query<VerificationState>(
            'SELECT xmin::text AS auth_version, auth_status, is_active, tesla_refresh_state, refresh_lock_expires FROM "User" WHERE id = $1', [userId],
        );
        return initial.rows[0];
    }

    async function firstSiteId(): Promise<string | undefined> {
        const sitesRes = await pool.query<{ id: string }>(membershipAccess
            ? 'SELECT site_id AS id FROM "SiteMember" WHERE user_id = $1 AND access_suspended_at IS NULL ORDER BY site_id LIMIT 1'
            : `SELECT id ${legacyOwner} WHERE s.user_id = $1 ORDER BY s.id LIMIT 1`, [userId]);
        return sitesRes.rows[0]?.id;
    }

    async function commit(initial: VerificationState, siteId: string | undefined, outcome: string) {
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
        `, [outcome, initial.is_active, userId, initial.auth_version, siteId ?? null, Date.now(), TRANSIENT_BACKOFF_MS]);
        if (updated.rowCount) return { saved: true } as const;
        const current = await pool.query<Pick<VerificationState, 'auth_status' | 'is_active'>>(
            'SELECT auth_status, is_active FROM "User" WHERE id = $1', [userId],
        );
        return { saved: false, latest: current.rows[0] } as const;
    }

    return { snapshot, firstSiteId, commit };
}
