import { touchSiteActivity } from '@/features/full-history/server/site-activity';
import { loadSettingsSection } from '@/features/settings/server/load-settings-section';
import { getCurrentSession } from '@/lib/auth-checks';
import { readHomeAdminRequest } from '@/lib/home-admin-request';
import { errorFields, logEvent, timePageStage } from '@/lib/observability';
import type { SiteRepo } from '@/lib/site-repo';
import type { SiteSettingsSection } from '@/lib/site-settings';
import { getSiteConnectionTokens } from '@/lib/tesla-client-factory';
import { requiresTeslaReconnect } from '@/lib/tesla-refresh-outcome';

type MemberLookup = () => Promise<string | undefined>;

async function loadHomeAdminRequest(siteId: string) {
    const session = await getCurrentSession();
    if (!session) return null;
    return readHomeAdminRequest(siteId, session).catch(() => {
        logEvent('error', 'home.admin.request.failed', { action: 'load' });
        return null;
    });
}

export async function showReturningSetup(repo: SiteRepo, siteId: string, getMemberId: MemberLookup): Promise<boolean> {
    // Only new, isolated setups need this account-specific read.
    if (!siteId.startsWith('setup-')) return false;
    try {
        const memberId = await getMemberId();
        return memberId ? await repo.isReturningSetup(siteId, memberId) : false;
    } catch {
        logEvent('warn', 'site.returning-setup.failed', { action: 'load' });
        return false;
    }
}

async function readConnection(siteId: string) {
    try {
        const tokens = await getSiteConnectionTokens(siteId);
        if (!tokens?.refresh_token || tokens.is_active === false || tokens.is_active === null || requiresTeslaReconnect(tokens)) {
            return 'reconnect';
        }
        return 'connected';
    } catch {
        logEvent('warn', 'site.connection.lookup.failed', { siteId });
        return 'unknown';
    }
}

async function recordVisit(siteId: string) {
    try {
        return await touchSiteActivity(siteId);
    } catch (error) {
        logEvent('warn', 'site.activity.failed', { siteId, ...errorFields(error) });
        return null;
    }
}

/** Only a ready, authorized dashboard counts as a visit. Never return connection tokens to the page. */
export async function loadDashboardContext(
    siteId: string, repo: SiteRepo, section: SiteSettingsSection | null, getMemberId: MemberLookup,
) {
    const [historyAccess, connection, settings, homeAdminRequest, returningSetup] = await Promise.all([
        timePageStage('visitMs', () => recordVisit(siteId)),
        timePageStage('connectionMs', () => readConnection(siteId)),
        timePageStage('settingsMs', () => loadSettingsSection(siteId, section, getMemberId)),
        timePageStage('homeAdminMs', () => loadHomeAdminRequest(siteId)),
        timePageStage('returningSetupMs', () => showReturningSetup(repo, siteId, getMemberId)),
    ]);
    return { historyAccess, connection, settings, homeAdminRequest, returningSetup };
}
