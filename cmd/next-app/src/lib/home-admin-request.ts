import { createHash } from 'node:crypto';
import { accountsSignInEnabled } from './accounts/accounts-flag';
import { pool } from './db';
import { siteMembershipEnabled } from './site-membership-flag';

export type HomeAdminRequest = {
    status: 'assigned' | 'claimable' | 'available' | 'pending' | 'held' | 'stale' | 'approved' | 'declined';
    key: string;
    withdrawKey: string;
    dismissKey: string;
};

type Action = 'accept' | 'withdraw' | 'claim';

function accountDismissKey(siteId: string, accountId: string): string {
    return createHash('sha256')
        .update(JSON.stringify(['home-admin-dismiss', siteId, accountId]))
        .digest('hex')
        .slice(0, 32);
}

export function homeAdminRequestsEnabled(action?: Action) {
    if (!accountsSignInEnabled() || !siteMembershipEnabled()) return false;
    const manual = process.env.HOME_ADMIN_REQUESTS === 'on';
    const selfService = process.env.HOME_ADMIN_CLAIMS === 'self-service';
    if (action === 'claim') return selfService || (manual && process.env.HOME_ADMIN_CLAIMS === 'on');
    if (action === 'accept') return manual;
    // Preserve withdrawal of existing requests while only self-service is open.
    return manual || selfService;
}

type Session = { id: string; sessionVersion: number };

/** Only a presentation key for each assigned site, never a permission or claim token. */
export async function assignedHomeNotices(siteIds: string[], session: Session): Promise<Map<string, string>> {
    if (!accountsSignInEnabled() || !siteMembershipEnabled() || !siteIds.length) return new Map();
    const { rows } = await pool.query<{ site_id: string }>(`
        SELECT site_id FROM public.legacy_admin_notice
        WHERE site_id = ANY($1::text[]) AND account_id = $2 AND session_version = $3
    `, [siteIds, session.id, session.sessionVersion]);
    return new Map(rows.map(({ site_id }) => [site_id, accountDismissKey(site_id, session.id)]));
}

// Keep the roster, operator fingerprint and case reference on the server.
export async function readHomeAdminRequest(siteId: string, session: Session) {
    if (!accountsSignInEnabled() || !siteMembershipEnabled()) return null;
    const claimsMode = !homeAdminRequestsEnabled() ? 'notice'
        : process.env.HOME_ADMIN_CLAIMS === 'self-service'
        ? 'self-service'
        : process.env.HOME_ADMIN_CLAIMS === 'on'
            ? 'on'
            : 'off';
    const result = await pool.query<Omit<HomeAdminRequest, 'dismissKey'>>(`
        SELECT 'assigned' AS status, 'assigned' AS key, '' AS "withdrawKey"
        FROM public.legacy_admin_notice
        WHERE site_id=$1 AND account_id=$2 AND session_version=$3
        UNION ALL
        SELECT status, key, withdraw_key FROM public.read_home_admin_request($1,$2,$3,$4)
        WHERE $4 <> 'notice'
        LIMIT 1
    `, [siteId, session.id, session.sessionVersion, claimsMode]);
    const row = result.rows[0];
    if (!row) return null;
    const request: HomeAdminRequest = { ...row, dismissKey: accountDismissKey(siteId, session.id) };
    if (!homeAdminRequestsEnabled('accept')) {
        if (request.status === 'available') return null;
        if (request.status === 'stale') return { ...request, status: 'held' as const };
    }
    return request;
}

export async function changeHomeAdminRequest(siteId: string, session: Session, key: string, action: Action) {
    if (!homeAdminRequestsEnabled(action)) return false;
    if (action === 'claim') {
        if (process.env.HOME_ADMIN_CLAIMS === 'self-service') {
            const accepted = await pool.query<{ changed: boolean }>(
                'SELECT public.accept_home_admin($1,$2,$3,$4) AS changed',
                [siteId, session.id, session.sessionVersion, key],
            );
            if (accepted.rows[0]?.changed === true) return true;
        }
        const result = await pool.query<{ changed: boolean }>(
            'SELECT public.claim_home_admin($1,$2,$3,$4) AS changed',
            [siteId, session.id, session.sessionVersion, key],
        );
        return result.rows[0]?.changed === true;
    }
    const result = await pool.query<{ changed: boolean }>(
        'SELECT public.change_home_admin_request($1,$2,$3,$4,$5) AS changed',
        [siteId, session.id, session.sessionVersion, key, action],
    );
    return result.rows[0]?.changed === true;
}
