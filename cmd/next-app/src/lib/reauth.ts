import { cookies } from 'next/headers';
import { homeReadMode } from './home-membership-access';
import { getAuthorizedSites, getCurrentUser } from './auth-checks';
import { accountsSignInEnabled } from './accounts/accounts-flag';
import { logEvent } from './observability';
import { UserRepo } from './user-repo';
import { requiresTeslaReconnect } from './tesla-refresh-outcome';
import type { ReauthReason } from './reauth-reason';

export type { ReauthReason } from './reauth-reason';

export interface ReauthOptions {
    requireTesla?: boolean;
    /** Only Home read surfaces. Each system still requires its own access check. */
    allowHomeRead?: boolean;
    requireEmail?: boolean;
    /** Log `auth.gate.shown` for a gate screen (default true). Pollers such as `/api/auth/status` pass false. */
    log?: boolean;
}

export async function resolveReauthReason(options: ReauthOptions = {}): Promise<ReauthReason | null> {
    const reason = await resolveReason(options);
    // Only with the switch on: the gate screens are the new behaviour being watched.
    // `signed-out` is every anonymous visit, so it is never logged.
    if (reason && reason !== 'signed-out' && options.log !== false && accountsSignInEnabled()) logEvent('info', 'auth.gate.shown', { reason });
    return reason;
}

async function resolveReason(options: ReauthOptions): Promise<ReauthReason | null> {
    const cookieStore = await cookies();
    if (!cookieStore.get('site_auth')?.value) return 'signed-out';

    const user = await getCurrentUser();
    if (!user) return 'session-expired';

    const canReadHome = async () => options.allowHomeRead && homeReadMode()
        && (await getAuthorizedSites('read')).length > 0;
    const repo = new UserRepo();
    if (!accountsSignInEnabled()) {
        if (options.requireTesla === false) return null;
        const state = await repo.getTeslaConnectionState(user.id);
        if (!state) return 'tesla-reconnect';
        if (!state.has_refresh_token || requiresTeslaReconnect(state)) return await canReadHome() ? null : 'tesla-reconnect';
        return null;
    }

    const state = await repo.getGateState(user.id);
    if (options.requireEmail !== false && !state?.email_verified) return 'email-unconfirmed';
    if (options.requireTesla === false) return null;
    if (!state) return 'tesla-reconnect';
    if (state.has_refresh_token && !requiresTeslaReconnect(state)) return null;
    if (await canReadHome()) return null;
    return !state.has_refresh_token && !state.has_tesla_subject ? 'tesla-connect' : 'tesla-reconnect';
}
