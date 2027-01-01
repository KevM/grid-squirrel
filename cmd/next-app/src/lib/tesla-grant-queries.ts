import { pool } from './db';
import { mappedHomeGuard } from './home-membership-access';
import { PAUSED_SITE_IDS } from './history-archive/paused-alias';
import { logEvent } from './observability';
import { decryptUserTokens } from './tesla-credential-storage';
import type { TeslaConnectionState } from './tesla-refresh-outcome';

type SiteGrant = TeslaConnectionState & {
    access_token: string;
    refresh_token: string;
    fleet_api_base_url: string | null;
    tesla_energy_site_id: string;
};
type GrantLookup = 'selected' | 'pinned' | 'command';

// m is the authorization boundary throughout this rollout. Both mappings
// share one account, grant and MVCC snapshot. A suspended member can still
// restore an existing hold, but cannot start a new command.
async function readSiteGrant<T extends SiteGrant>(lookup: GrantLookup, from: string, where: string, params: string[]) {
    const configured = process.env.SYSTEM_CONNECTION_READS;
    const mode = configured === 'shadow' || configured === 'system' ? configured : 'legacy';
    const query = (compare: boolean) => pool.query<T & { system_resource?: string | null; matches?: boolean }>(`
        SELECT u.access_token, u.refresh_token, ${lookup === 'selected' ? 'u.id as user_id,' : ''}
               m.tesla_energy_site_id, u.fleet_api_base_url, u.is_active, u.auth_status, u.tesla_refresh_state,
               u.refresh_lock_expires, u.tesla_refresh_retry_after
               ${compare ? `, c.resource_id AS system_resource,
                 (c.resource_id, c.access_suspended_at, c.commands_denied_at)
                 IS NOT DISTINCT FROM (m.tesla_energy_site_id, m.access_suspended_at, m.commands_denied_at) AS matches` : ''}
        ${from}
        ${compare ? `LEFT JOIN "SystemConnection" c
          ON c.energy_system_id = m.site_id AND c.account_id = m.user_id AND c.provider = 'tesla'` : ''}
        WHERE ${where}
    `, params);
    if (mode === 'legacy') return (await query(false)).rows[0] ?? null;

    // An older schema must not prevent a pending reserve restoration. Only
    // retry schema/permission errors, never a timeout or a Tesla request.
    const { rows } = await query(true).catch((error: unknown) => {
        if (!(error instanceof Error) || !('code' in error) ||
            !['42P01', '42703', '42501'].includes(String(error.code))) throw error;
        logEvent('warn', 'site.connection.unavailable', { mode, lookup });
        return query(false);
    });
    if (!rows.length) return null;
    const { system_resource, matches, ...grant } = rows[0];
    if (matches === undefined) return grant;
    if (!matches) {
        logEvent('warn', 'site.connection.mismatch', { mode, lookup });
    } else if (mode === 'shadow') {
        logEvent('info', 'site.connection.compared', { mode, lookup });
    } else if (mode === 'system' && system_resource != null) {
        grant.tesla_energy_site_id = system_resource;
    }
    return grant;
}

export async function getTokens(userId: string): Promise<{ access_token: string, refresh_token: string, fleet_api_base_url: string | null } & TeslaConnectionState | null> {
    const res = await pool.query('SELECT access_token, refresh_token, fleet_api_base_url, is_active, auth_status, tesla_refresh_state, refresh_lock_expires, tesla_refresh_retry_after FROM "User" WHERE id = $1', [userId]);
    if (res.rows.length === 0) return null;
    return decryptUserTokens(res.rows[0], userId);
}

export async function getTokensForSite(siteId: string): Promise<(SiteGrant & { user_id: string }) | null> {
    const grant = await readSiteGrant<SiteGrant & { user_id: string }>('selected', `
        FROM "User" u
        JOIN "Site" s ON s.tesla_connection_user_id = u.id
        JOIN "SiteMember" m ON m.site_id = s.id AND m.user_id = u.id AND m.access_suspended_at IS NULL
    `, 's.id = $1', [siteId]);
    return grant && decryptUserTokens(grant, grant.user_id);
}

/** Fresh credentials and Tesla ID for one pinned member, even if the connection moved. */
export async function getTokensForSiteMember(siteId: string, userId: string, forCommand = false): Promise<SiteGrant | null> {
    const grant = await readSiteGrant<SiteGrant>(forCommand ? 'command' : 'pinned',
        'FROM "SiteMember" m JOIN "User" u ON u.id = m.user_id',
        `m.site_id = $1 AND m.user_id = $2
          ${forCommand ? `AND m.access_suspended_at IS NULL ${mappedHomeGuard('m')} AND m.site_id NOT IN (${PAUSED_SITE_IDS})` : ''}`,
        [siteId, userId]);
    return grant && decryptUserTokens(grant, userId);
}
