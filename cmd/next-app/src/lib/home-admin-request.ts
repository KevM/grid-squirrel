import { accountsSignInEnabled } from './accounts/accounts-flag';
import { pool } from './db';
import { siteMembershipEnabled } from './site-membership-flag';

export type HomeAdminRequest = {
    status: 'claimable' | 'available' | 'pending' | 'held' | 'stale' | 'approved' | 'declined';
    key: string;
    withdrawKey: string;
};

export function homeAdminRequestsEnabled() {
    return process.env.HOME_ADMIN_REQUESTS === 'on' && accountsSignInEnabled() && siteMembershipEnabled();
}

type Session = { id: string; sessionVersion: number };

// Keep the roster, operator fingerprint and case reference on the server.
export async function readHomeAdminRequest(siteId: string, session: Session) {
    if (process.env.HOME_ADMIN_CLAIMS === 'on') {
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
    return result.rows[0] ?? null;
}

export async function changeHomeAdminRequest(siteId: string, session: Session, key: string, action: 'accept' | 'withdraw' | 'claim') {
    if (action === 'claim') {
        if (process.env.HOME_ADMIN_CLAIMS !== 'on' || !homeAdminRequestsEnabled()) return false;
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
