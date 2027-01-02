import { assertTeslaConnection, isTeslaConnectionRequired } from '../tesla-refresh-outcome';
import { TeslaClient } from '../tesla-client';
import type { TeslaClientConfig } from '../tesla-fleet-transport';
import { isTeslaAuthError } from '../tesla-fleet-errors';
import type { SiteRepo } from '../site-repo';
import * as accountOps from '../user-repo';
import { createEnergyRepo } from '../energy-repo-factory';
import type { EnergyRepo } from '../energy-repo';
import { TeslaTokenRepo } from '../tesla-token-repo';
import { Importer } from '../importer';
import type { SiteWithTariffs } from '../db-types';

export interface RecoveryDeps {
    siteRepo: SiteRepo;
    energyRepo?: Pick<EnergyRepo, 'hasData' | 'getUsageByTOU'> & Partial<Pick<EnergyRepo, 'getBillOutlook'>>;
    teslaTokenRepo?: Pick<TeslaTokenRepo, 'getLockedUserRefreshHandler'>;
    teslaClientCreator?: (config: TeslaClientConfig) => TeslaClient;
    importerCreator?: (client: TeslaClient) => Pick<Importer, 'ensureSite'>;
}

function recoveryImporter(siteId: string, site: SiteWithTariffs | undefined, deps: RecoveryDeps) {
    const teslaTokenRepo = deps.teslaTokenRepo || new TeslaTokenRepo();
    const accessToken = site?.access_token;
    const refreshToken = site?.refresh_token;

    // The selected Tesla connection's member, which can differ from the legacy owner.
    const ownerId = site?.token_owner_id ?? undefined;
    const handlers = ownerId ? teslaTokenRepo.getLockedUserRefreshHandler(ownerId) : null;
    // A missing grant must still reach the reauthentication path.
    const config: TeslaClientConfig = {
        accessToken: accessToken ?? '',
        beforeRequest: async () => {
            const current = ownerId ? await accountOps.getTokensForSiteMember(siteId, ownerId) : null;
            assertTeslaConnection(current);
            if (!current?.tesla_energy_site_id) throw new Error(`Tesla site mapping missing for ${siteId}`);
            return current;
        },
        requireTeslaSiteMapping: true,
        refreshToken: refreshToken ?? undefined,
        tokenRefreshHandler: handlers?.refreshHandler,
        onTokenError: handlers?.errorHandler,
        onTokenUpdate: async () => {
            console.log('Token update callback triggered (Site Page Service).');
        },
        baseUrl: site?.fleet_api_base_url,
        onBaseUrlChange: ownerId ? (baseUrl) => accountOps.setFleetApiBaseUrl(ownerId, baseUrl) : undefined
    };

    const teslaClient = deps.teslaClientCreator
        ? deps.teslaClientCreator(config)
        : new TeslaClient(config);

    return deps.importerCreator
        ? deps.importerCreator(teslaClient)
        : new Importer(teslaClient);
}

type RecoveryResult = { status: 'auth-failure' } | { status: 'checked'; hasData: boolean };

/** A missing site and missing history can coincide. One import covers both. */
export async function recoverSitePage(siteId: string, hasData: boolean, deps: RecoveryDeps): Promise<RecoveryResult> {
    const site = await deps.siteRepo.getSite(siteId, { includeTokens: true });
    // The site may have appeared between the cached read and this uncached one.
    if (site && hasData) return { status: 'checked', hasData };

    const importer = recoveryImporter(siteId, site, deps);
    try {
        await importer.ensureSite(siteId);
    } catch (error) {
        if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) return { status: 'auth-failure' };
        // Only missing-site recovery can be rescued by a concurrent import.
        if (site) throw error;
        const energy = deps.energyRepo ?? createEnergyRepo('UTC');
        if (!await energy.hasData(siteId)) throw error;
        return { status: 'checked', hasData: true };
    }
    return { status: 'checked', hasData };
}
