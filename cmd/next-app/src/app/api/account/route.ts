import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { getCurrentUser } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { requiresTeslaReconnect } from '@/lib/tesla-refresh-outcome';
import { UserRepo } from '@/lib/user-repo';

export const dynamic = 'force-dynamic';

// Account settings belong to the session, independent of the selected home.
// Read connection metadata only. Opening Settings must never refresh a Tesla token.
export const GET = observeRoute('/api/account', async () => {
    if (!accountsSignInEnabled()) return notFound();
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);
    const repo = new UserRepo();
    const [details, gate] = await Promise.all([repo.getAccountDetails(user.id), repo.getGateState(user.id)]);
    if (!details || !gate?.is_active) return json({ error: 'unauthorized' }, 401);

    const verified = Boolean(details.email_verified_at && details.email);
    return json({
        email: verified ? details.email : null,
        verified,
        tesla: !gate.has_refresh_token ? 'disconnected' : requiresTeslaReconnect(gate) ? 'reconnect' : 'connected',
    });
});
