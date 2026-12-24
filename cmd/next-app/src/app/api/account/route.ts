import { accountsSignInEnabled } from '@/lib/accounts/accounts-flag';
import { json, notFound } from '@/lib/accounts/passkey-http';
import { getCurrentUser } from '@/lib/auth-checks';
import { observeRoute } from '@/lib/observability';
import { requiresTeslaReconnect } from '@/lib/tesla-refresh-outcome';
import { SiteRepo } from '@/lib/site-repo';
import { UserRepo } from '@/lib/user-repo';

export const dynamic = 'force-dynamic';

function calendarDate(value: string | null) {
    const day = value?.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
    if (!day || !Number.isFinite(Date.parse(day))) return undefined;
    return new Date(day).toISOString().startsWith(day) ? day : undefined;
}

async function powerwallsForUser(userId: string) {
    const rows = await new SiteRepo().getPowerwallsForUser(userId);
    const entries = [];
    for (const row of rows) {
        const count = typeof row.count === 'number' && Number.isSafeInteger(row.count) && row.count > 0
            ? row.count : undefined;
        // Generic battery types and firmware versions do not identify a generation.
        const model = row.model?.trim().match(/^Powerwall(?: [123]|\+)$/i)?.[0];
        const installed = calendarDate(row.installed);
        const systemDate = !installed && (count || model) ? calendarDate(row.systemDate) : undefined;
        if (count || model || installed) entries.push([row.id, { count, model, installed, systemDate }]);
    }
    return entries.length ? Object.fromEntries(entries) : undefined;
}

// Account settings belong to the session, independent of the selected home.
// Read connection metadata only. Opening Settings must never refresh a Tesla token.
export const GET = observeRoute('/api/account', async () => {
    if (!accountsSignInEnabled()) return notFound();
    const user = await getCurrentUser();
    if (!user) return json({ error: 'unauthorized' }, 401);
    const repo = new UserRepo();
    const [details, gate] = await Promise.all([repo.getAccountDetails(user.id), repo.getGateState(user.id)]);
    if (!details || !gate?.is_active) return json({ error: 'unauthorized' }, 401);

    const created = Number(details.created_at);
    const verified = Boolean(details.email_verified_at && details.email);
    const tesla = !gate.has_refresh_token ? 'disconnected' : requiresTeslaReconnect(gate) ? 'reconnect' : 'connected';
    return json({
        email: verified ? details.email : null,
        verified,
        memberSince: created > 0 && Number.isFinite(created) ? created : undefined,
        tesla,
        powerwalls: tesla === 'connected' ? await powerwallsForUser(user.id) : undefined,
    });
});
