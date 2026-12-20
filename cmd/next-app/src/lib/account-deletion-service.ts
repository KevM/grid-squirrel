import { AccountDeletionRepo, ActiveBatterySaverError } from './account-deletion-repo';
import { BatteryHoldRepo } from './battery-hold-repo';
import { createSiteTeslaClient, restoreBattery, type RestoreResult } from './battery-hold-service';
import { accountFingerprint, logEvent } from './observability';
import { sweepAfterDeletion } from './history-archive/post-delete-sweep';
import { SiteRepo } from './site-repo';
import { createTeslaClientForSiteMember } from './tesla-client-factory';

export interface AccountDeletionSite {
    id: string;
    name: string;
    /** True when another member also belongs to this site. */
    shared: boolean;
    /** The other members' emails, for the leave-or-delete choice on a shared site. */
    otherMembers: string[];
    /** The reserve of the active Battery Saver session, or null when none is running. */
    batterySaverReserve: number | null;
    /** True when leaving alone ends Battery Saver (no other usable member could keep it going). */
    restoredOnLeave: boolean;
}

export type AccountDeletionResult =
    | { status: 'deleted'; sitesDeleted: number; sitesRetained: number }
    | { status: 'needs_reconnect' }
    | { status: 'battery_saver_pending' };

export async function getAccountDeletionSites(userId: string): Promise<AccountDeletionSite[]> {
    const overview = await new AccountDeletionRepo().getSitesForDeletion(userId);
    return overview.map(site => ({
        id: site.id,
        name: site.name,
        shared: site.shared,
        otherMembers: site.otherMembers,
        batterySaverReserve: site.activeHoldOriginalReserve,
        restoredOnLeave: !site.hasOtherUsableMember,
    }));
}

async function restoreSiteBatterySaver(siteId: string, userId: string, repo: BatteryHoldRepo): Promise<RestoreResult> {
    // The departing member's own grant first: on a shared site the connection user may be
    // read-only (commands denied) while the leaving member can still send commands.
    const client = (await createTeslaClientForSiteMember(siteId, userId)) ?? (await createSiteTeslaClient(siteId));
    if (!client) return { status: 'needs_reauth' };
    return restoreBattery({ client, repo, siteId, actorUserId: userId, reason: 'manual' });
}

/**
 * Restores any active Battery Saver session on sites that will be deleted or have no
 * other usable member, deletes the account in one transaction, and repairs the Tesla
 * connection for any surviving shared sites. `deleteSiteIds` names shared sites the
 * user chose to delete for every member instead of just leaving.
 */
export async function deleteAccount(userId: string, deleteSiteIds: string[] = []): Promise<AccountDeletionResult> {
    const accountId = accountFingerprint(userId);
    const deletionRepo = new AccountDeletionRepo();
    const siteRepo = new SiteRepo();
    const holdRepo = new BatteryHoldRepo();

    for (const site of await deletionRepo.getSitesForDeletion(userId)) {
        if (site.activeHoldOriginalReserve === null) continue;
        if (site.hasOtherUsableMember && !deleteSiteIds.includes(site.id)) continue;
        const restore = await restoreSiteBatterySaver(site.id, userId, holdRepo);
        if (restore.status === 'needs_reauth') {
            logEvent('warn', 'user.account-deletion.blocked', { accountId, reason: 'needs_reconnect' });
            return { status: 'needs_reconnect' };
        }
        if (restore.status === 'error') {
            logEvent('warn', 'user.account-deletion.blocked', { accountId, reason: 'restore_unconfirmed' });
            return { status: 'battery_saver_pending' };
        }
    }

    let deletedSiteIds: string[];
    let survivingSiteIds: string[];
    try {
        const result = await deletionRepo.deleteAccount(userId, deleteSiteIds);
        if (result === 'awaiting_readback') {
            logEvent('warn', 'user.account-deletion.blocked', { accountId, reason: 'awaiting_readback' });
            return { status: 'battery_saver_pending' };
        }
        ({ deletedSiteIds, survivingSiteIds } = result);
    } catch (error) {
        if (error instanceof ActiveBatterySaverError) {
            logEvent('warn', 'user.account-deletion.blocked', { accountId, reason: 'battery_saver_started' });
            return { status: 'battery_saver_pending' };
        }
        logEvent('error', 'user.account-deletion.failed', { accountId });
        throw error;
    }

    // The account is gone. Isolate each follow-up so one failure cannot
    // suppress the rest or turn success into an invitation to repeat deletion.
    // Connection repair and archive tombstone sweeps also run on cron.
    async function cleanup(step: 'connection' | 'cache' | 'archive', run: () => unknown) {
        try {
            await run();
        } catch {
            logEvent('warn', 'user.account-deletion.cleanup-failed', { accountId, step });
        }
    }

    for (const siteId of survivingSiteIds) {
        await cleanup('connection', () => siteRepo.repairConnection(siteId));
    }
    for (const siteId of [...survivingSiteIds, ...deletedSiteIds]) {
        await cleanup('cache', () => siteRepo.invalidateCache(siteId));
    }
    if (deletedSiteIds.length > 0) await cleanup('archive', () => sweepAfterDeletion(deletedSiteIds));

    logEvent('info', 'user.account-deletion.completed', {
        accountId,
        sitesDeleted: deletedSiteIds.length,
        sitesRetained: survivingSiteIds.length,
    });
    return {
        status: 'deleted',
        sitesDeleted: deletedSiteIds.length,
        sitesRetained: survivingSiteIds.length,
    };
}
