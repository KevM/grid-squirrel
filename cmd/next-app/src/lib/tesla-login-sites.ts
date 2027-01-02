import { homeReadMode } from './home-membership-access';
import { siteMembershipEnabled } from './site-membership-flag';
import { isArchiveErasurePending } from './history-archive/paused-alias';
import { SiteMembershipService } from './site-membership-service';
import { Importer } from './importer';
import { accountFingerprint, errorFields, logEvent } from './observability';
import type { TeslaClient } from './tesla-client';
import type { FleetProduct } from './tesla-fleet-contract';
import type { SiteRepo } from './site-repo';

export type LoginSitesResult =
    | {
        status: 'fleet-api-failed';
        reason: 'region' | 'upstream' | 'sites';
      }
    | {
        status: 'success';
        userId: string;
        siteIds: string[];
        archivePending?: boolean;
        noEnergyProducts?: boolean;
        roles: string[];
      };

interface LoginSites {
    client: TeslaClient;
    userId: string;
    roles: string[];
    siteRepo: SiteRepo;
    products: FleetProduct[];
    productsFetched: boolean;
    productsFetchedAt: Date;
    importerCreator?: (client: TeslaClient) => Pick<Importer, 'ensureSite'>;
    storeLearnedBaseUrl: () => Promise<void>;
}

// Called after credential persistence. A failed Fleet read must never prune memberships.
export async function resolveLoginSites({
    client, userId, roles, siteRepo, products, productsFetched, productsFetchedAt,
    importerCreator, storeLearnedBaseUrl,
}: LoginSites): Promise<LoginSitesResult> {
    const shared = siteMembershipEnabled();
    const createImporter = () => importerCreator ? importerCreator(client) : new Importer(client);
    const siteIds: string[] = [];
    let archivePending = false;
    let joinBlocked = false;
    let resolvedBeforeFiltering = false;
    const importableProducts = products.filter(
        (product): product is FleetProduct & { energy_site_id: number } => Boolean(product.energy_site_id)
    );

    if (shared && productsFetched) {
        const importer = createImporter();
        try {
            siteIds.push(...await new SiteMembershipService(client, importer).syncLogin(
                userId, products, productsFetchedAt, () => { archivePending = true; }, () => { joinBlocked = true; }));
            if (homeReadMode()) {
                // Tesla discovery can omit explicit members' systems or include
                // revoked mappings. Both web and mobile get the current readable set.
                // A successful reconciliation can leave zero visible systems after revocation.
                resolvedBeforeFiltering = siteIds.length > 0;
                const readable = await siteRepo.getSiteSummariesForUser(userId);
                siteIds.splice(0, siteIds.length, ...readable.map(site => site.id));
            }
        } catch (err) {
            console.error('[TeslaAuthService] Failed to reconcile shared site memberships:', err);
            logEvent('warn', 'tesla.sign-in.membership-sync-failed', {
                accountId: accountFingerprint(userId), productCount: products.length, ...errorFields(err),
            });
            return { status: 'fleet-api-failed', reason: 'sites' };
        }
    } else if (importableProducts.length > 0) {
        const importer = createImporter();

        for (const product of importableProducts) {
            const siteId = product.energy_site_id.toString();

            try {
                await importer.ensureSite(siteId, userId);
                await siteRepo.assignSiteToUser(siteId, userId);
                siteIds.push(siteId);
                console.log(`[TeslaAuthService] Linked site ${siteId} to account ${accountFingerprint(userId)}.`);
            } catch (err) {
                if (isArchiveErasurePending(err)) {
                    archivePending = true;
                    continue;
                }
                console.error(`[TeslaAuthService] Failed to import/assign site ${siteId}:`, err);
                logEvent('warn', 'tesla.sign-in.site-assign-failed', {
                    siteId, accountId: accountFingerprint(userId), ...errorFields(err),
                });
            }
        }

    }

    if (productsFetched && !shared) {
        // A later product can reveal a match after an earlier import succeeded.
        const listedIds = importableProducts.map(p => p.energy_site_id.toString());
        const paused = new Set(await siteRepo.pausedSiteIds(listedIds));
        if (paused.size) {
            archivePending = true;
            siteIds.splice(0, siteIds.length, ...siteIds.filter(id => !paused.has(id)));
        }
        await siteRepo.removeSitesMissingFromTesla(userId, listedIds, productsFetchedAt);
    }

    const siteSummary = {
        accountId: accountFingerprint(userId), productCount: products.length,
        importableCount: importableProducts.length, resolvedCount: siteIds.length,
        membershipEnabled: shared,
    };
    if (!archivePending && !joinBlocked && !resolvedBeforeFiltering
        && importableProducts.length > 0 && siteIds.length === 0 && !roles.includes('admin')) {
        logEvent('warn', 'tesla.sign-in.no-sites', siteSummary);
        await storeLearnedBaseUrl();
        return { status: 'fleet-api-failed', reason: 'sites' };
    }

    logEvent('info', 'tesla.sign-in.sites-resolved', siteSummary);
    await storeLearnedBaseUrl();

    return {
        status: 'success',
        userId,
        siteIds,
        ...(productsFetched && importableProducts.length === 0 ? { noEnergyProducts: true } : {}),
        ...(archivePending ? { archivePending: true } : {}),
        roles
    };
}
