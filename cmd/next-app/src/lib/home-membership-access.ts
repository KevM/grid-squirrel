import { siteMembershipEnabled } from './site-membership-flag';

/** Keep compat available after the first unmapped invite. Both modes require
 * shared-site reconciliation so a legacy import cannot replace the owner. */
export function homeReadMode() {
    const mode = process.env.HOME_MEMBERSHIP_READS;
    return siteMembershipEnabled() && (mode === 'home' || mode === 'compat') ? mode : null;
}

/** Project each account once per system. Keep the mapping separate so a
 * read grant cannot authorize equipment or satisfy a legacy integration FK.
 * Callers still apply the system-wide archive pause where appropriate. */
export function readableMembersSql(): string {
    const mode = homeReadMode();
    if (!mode) return '"SiteMember"';
    return `(SELECT keys.site_id, keys.user_id, COALESCE(h.joined_at, m.joined_at) AS joined_at,
            m.access_suspended_at, m.user_id IS NULL AS read_only
        FROM (
            SELECT site_id, user_id FROM "SiteMember"
            UNION
            ${EXPLICIT_SYSTEM_MEMBERS}
        ) keys
        JOIN "Site" s ON s.id = keys.site_id
        JOIN "UtilityService" us ON us.id = s.utility_service_id
        JOIN "User" a ON a.id = keys.user_id AND a.is_active
        LEFT JOIN "HomeMembership" h ON h.home_id = us.home_id AND h.account_id = a.id
        LEFT JOIN "SiteMember" m ON m.site_id = s.id AND m.user_id = a.id
        WHERE h.suspended_at IS NULL AND m.access_suspended_at IS NULL AND NOT EXISTS (
            SELECT FROM "HomeMembershipRemoval" r WHERE r.home_id = us.home_id AND r.account_id = a.id
        ) AND (h.basis = 'explicit' OR (m.user_id IS NOT NULL ${mode === 'home' ? `
            AND h.basis = 'tesla' AND h.verified_until > now()
            AND (a.membership_proof_invalidated_at IS NULL OR m.last_seen_in_tesla_at > a.membership_proof_invalidated_at)
            AND NULLIF(a.refresh_token, '') IS NOT NULL AND a.auth_status IS DISTINCT FROM 'revoked'
            AND a.tesla_refresh_state IS DISTINCT FROM 'reconnect_required'` : ''})))`;
}

/** Recheck a caller already joined to a system mapping, including on token use. */
export function mappedHomeGuard(alias: 'sm' | 'm' | 'owner'): string {
    return homeReadMode() ? `AND EXISTS (SELECT FROM ${readableMembersSql()} allowed
        WHERE allowed.site_id=${alias}.site_id AND allowed.user_id=${alias}.user_id)` : '';
}

/** Retention includes suspended members. Losing a Tesla mapping cannot delete their history. */
export const EXPLICIT_SYSTEM_MEMBERS = `SELECT system.id AS site_id, h.account_id AS user_id
    FROM "Site" system JOIN "UtilityService" us ON us.id = system.utility_service_id
    JOIN "HomeMembership" h ON h.home_id = us.home_id WHERE h.basis = 'explicit'`;

export function retainedMembersSql(purpose?: 'account-deletion' | 'orphan-purge'): string {
    // A read-mode rollback or pre-reader claim rollout must never discard an explicit member's history.
    return purpose === 'account-deletion' || purpose === 'orphan-purge' || homeReadMode()
        ? `(SELECT site_id, user_id FROM "SiteMember" UNION ${EXPLICIT_SYSTEM_MEMBERS})`
        : '"SiteMember"';
}
