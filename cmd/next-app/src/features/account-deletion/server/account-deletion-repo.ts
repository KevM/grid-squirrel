import { isSafeDeletionSelection } from '@/features/account-deletion/contracts/deletion';
import { pool } from '@/lib/db';
import { lockBatterySaverSites } from '@/features/battery-saver/server/battery-saver-guard';
import { withTransaction } from '@/lib/pg-transaction';
import { needsReserveReadback } from './deletion-readback';
import { classifyLockedSites } from './deletion-sites';
import { removeMemberships, removePersonalData, removeSignInIdentity } from './remove-account-data';

export { getSitesForDeletion, type SiteDeletionOverview } from './deletion-sites';
export { ActiveBatterySaverError } from '@/features/battery-saver/server/battery-saver-guard';

export interface AccountDeletionCommitResult {
    deletedSiteIds: string[];
    survivingSiteIds: string[];
}

/**
 * Removes the account, its memberships, its TRMNL installations, and any site
 * where this user was the last member.
 *
 * Returns awaiting_readback without removing data when a restoration still
 * needs confirmation. Only an exhausted readback may be rescheduled.
 * Locking User and Site rows in deterministic id order serializes concurrent
 * member deletions and blocks new holds or memberships until commit.
 */
export async function deleteAccount(userId: string, legacySelection?: unknown): Promise<AccountDeletionCommitResult | 'awaiting_readback'> {
    if (!isSafeDeletionSelection(legacySelection)) throw new Error('Invalid deletion selection');
    return withTransaction(pool, async client => {
        const user = await client.query('SELECT id FROM "User" WHERE id = $1 FOR UPDATE', [userId]);
        if (user.rowCount === 0) return { deletedSiteIds: [], survivingSiteIds: [] };

        const { allSiteIds, sitesNeedingRestore } = await lockBatterySaverSites(client, userId, [], true, 'account-deletion');
        if (await needsReserveReadback(client, sitesNeedingRestore)) return 'awaiting_readback';

        await removePersonalData(client, userId);
        const sites = await classifyLockedSites(client, userId, allSiteIds, sitesNeedingRestore);
        await removeMemberships(client, userId, sites.deletedSiteIds);
        await removeSignInIdentity(client, userId);
        return sites;
    });
}
