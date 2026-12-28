import { accountsSignInEnabled } from './accounts/accounts-flag';
import { pool } from './db';
import { siteMembershipEnabled } from './site-membership-flag';

export type HomeAdminRequest = {
    status: 'claimable' | 'available' | 'pending' | 'held' | 'stale' | 'approved' | 'declined';
    key: string;
    withdrawKey: string;
};

type Action = 'accept' | 'withdraw' | 'claim';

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

// Keep the roster, operator fingerprint and case reference on the server.
export async function readHomeAdminRequest(siteId: string, session: Session) {
    if (!homeAdminRequestsEnabled()) return null;
    if (process.env.HOME_ADMIN_CLAIMS === 'self-service') {
        const result = await pool.query<HomeAdminRequest>(`
            SELECT 'claimable' AS status, claim_key AS key, '' AS "withdrawKey"
            FROM public.self_service_home_admin
            WHERE site_id=$1 AND account_id=$2 AND session_version=$3
        `, [siteId, session.id, session.sessionVersion]);
        if (result.rows[0]) return result.rows[0];
    } else if (process.env.HOME_ADMIN_CLAIMS === 'on') {
        const offer = await pool.query<{ key: string }>(`
            SELECT claim_key AS key FROM public.home_admin_offer
            WHERE site_id=$1 AND account_id=$2 AND session_version=$3
        `, [siteId, session.id, session.sessionVersion]);
        if (offer.rows[0]) return { status: 'claimable' as const, key: offer.rows[0].key, withdrawKey: '' };
    }
    const result = await pool.query<HomeAdminRequest>(`
        SELECT status,form_key AS key,withdraw_key AS "withdrawKey" FROM public.home_admin_request_status
        WHERE site_id=$1 AND account_id=$2 AND session_version=$3
    `, [siteId, session.id, session.sessionVersion]);
    const request = result.rows[0];
    if (!homeAdminRequestsEnabled('accept')) {
        if (request?.status === 'available') return null;
        if (request?.status === 'stale') return { ...request, status: 'held' as const };
    }
    return request ?? null;
}

export async function changeHomeAdminRequest(siteId: string, session: Session, key: string, action: Action) {
    if (!homeAdminRequestsEnabled(action)) return false;
    if (action === 'claim') {
        const result = await pool.query<{ changed: boolean }>(
            process.env.HOME_ADMIN_CLAIMS === 'self-service'
                ? 'SELECT public.accept_home_admin($1,$2,$3,$4) AS changed'
                : 'SELECT public.claim_home_admin($1,$2,$3,$4) AS changed',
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
