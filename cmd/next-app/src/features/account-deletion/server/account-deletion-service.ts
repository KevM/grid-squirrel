import { isSafeDeletionSelection } from '@/features/account-deletion/contracts/deletion';
import { AccountDeletionRepo, ActiveBatterySaverError } from './account-deletion-repo';
import { BatteryHoldRepo } from '@/features/battery-saver/server/battery-hold-repo';
import { createSiteTeslaClient, restoreBattery, type RestoreResult } from '@/features/battery-saver/server/battery-hold-service';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { verifyAfterAccountDeletion } from '@/lib/history-archive/post-delete-sweep';
import { SiteRepo } from '@/lib/site-repo';
import { createTeslaClientForSiteMember } from '@/lib/tesla-client-factory';

export interface AccountDeletionSite {
    id: string;
    name: string;
    /** True when another member also belongs to this site. */
    shared: boolean;
    /** The other members' emails, shown when reviewing a shared home. */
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
    const overview = await new AccountDeletionRepo().getSitesForDeletion(userId, 'customer');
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
    return restoreBattery({ client, repo, siteId, actorUserId: userId, reason: 'manual', accountDeletion: true });
}

/**
 * Restores any active Battery Saver session on sites that will be deleted or have no
 * other usable member, deletes the account in one transaction, and repairs the Tesla
 * connection for any surviving shared sites.
 */
export async function deleteAccount(userId: string, legacySelection?: unknown): Promise<AccountDeletionResult> {
    if (!isSafeDeletionSelection(legacySelection)) throw new Error('Invalid deletion selection');
    const accountId = accountFingerprint(userId);
    const deletionRepo = new AccountDeletionRepo();
    const siteRepo = new SiteRepo();
    const holdRepo = new BatteryHoldRepo();

    function blocked(reason: string) {
        logEvent('warn', 'user.account-deletion.blocked', {
            accountId, reason, escalateWithinBusinessDays: 1,
        });
    }

    let deletedSiteIds: string[];
    let survivingSiteIds: string[];
    try {
        for (const site of await deletionRepo.getSitesForDeletion(userId)) {
            if (site.activeHoldOriginalReserve === null) continue;
            if (site.hasOtherUsableMember) continue;
            const restore = await restoreSiteBatterySaver(site.id, userId, holdRepo);
            if (restore.status === 'needs_reauth') {
                blocked('needs_reconnect');
                return { status: 'needs_reconnect' };
            }
            if (restore.status === 'error') {
                blocked('restore_unconfirmed');
                return { status: 'battery_saver_pending' };
            }
        }

        const result = await deletionRepo.deleteAccount(userId);
        if (result === 'awaiting_readback') {
            blocked('awaiting_readback');
            return { status: 'battery_saver_pending' };
        }
        ({ deletedSiteIds, survivingSiteIds } = result);
    } catch (error) {
        if (error instanceof ActiveBatterySaverError) {
            blocked('battery_saver_started');
            return { status: 'battery_saver_pending' };
        }
        logEvent('error', 'user.account-deletion.failed', { accountId, escalateWithinBusinessDays: 1 });
        throw error;
    }

    // A returned sweep is not proof of erasure. Record follow-up before cleanup.
    logEvent('info', 'user.account-deletion.primary-removed', {
        accountId,
        sitesDeleted: deletedSiteIds.length,
        sitesRetained: survivingSiteIds.length,
        ...(deletedSiteIds.length > 0 && {
            archiveVerificationDueAt: new Date(Date.now() + 7 * 86_400_000).toISOString(),
        }),
    });

    // The account is gone. Isolate each follow-up so one failure cannot
    // suppress the rest or turn success into an invitation to repeat deletion.
    // The durable archive manifest survives interrupted follow-up.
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
    if (deletedSiteIds.length > 0) await cleanup('archive', () => verifyAfterAccountDeletion(deletedSiteIds));

    return {
        status: 'deleted',
        sitesDeleted: deletedSiteIds.length,
        sitesRetained: survivingSiteIds.length,
    };
}
