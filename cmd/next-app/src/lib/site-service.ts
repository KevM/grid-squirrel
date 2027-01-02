import { isSessionRevoked } from './session-revocation-repo';
import { assertTeslaConnection, isTeslaConnectionRequired } from './tesla-refresh-outcome';
import type { Site } from './db';
import { TeslaClient } from './tesla-client';
import type { TeslaClientConfig } from './tesla-fleet-transport';
import { isTeslaAuthError } from './tesla-fleet-errors';
import { SiteRepo } from './site-repo';
import { validateSessionAgainstAuthState, verifySiteToken } from './auth-jwt';
import * as accountOps from './user-repo';
import { UserAuthState } from './user-repo';
import { createEnergyRepo } from './energy-repo-factory';
import type { EnergyRepo } from './energy-repo';
import { TeslaTokenRepo } from './tesla-token-repo';
import { Importer } from './importer';
import { logSessionRejection, timePageStage } from './observability';
import { DEFAULT_SITE_TAB, type SiteTabId } from '@/features/dashboard/domain/site-tabs';
import { loadSiteBilling, type SiteBillingData } from '@/features/billing/server/load-site-billing';

export interface SiteServiceDeps {
    teslaClient?: Pick<TeslaClient, 'getProducts'>;
    siteRepo: SiteRepo;
    siteAuthToken?: string;
    // DB auth-state resolution (active status + session_version + roles).
    // Defaults to the real accountOps.getAuthState; injectable for tests.
    getAuthState?: (userId: string) => Promise<UserAuthState | null>;
    energyRepo?: Pick<EnergyRepo, 'hasData' | 'getUsageByTOU'> & Partial<Pick<EnergyRepo, 'getBillOutlook'>>;
    teslaTokenRepo?: Pick<TeslaTokenRepo, 'getLockedUserRefreshHandler'>;
    teslaClientCreator?: (config: TeslaClientConfig) => TeslaClient;
    importerCreator?: (client: TeslaClient) => Pick<Importer, 'ensureSite'>;
    /** Optional request-memoized access check (e.g. `verifySiteAccess`) to avoid repeating auth DB queries. */
    verifyAccess?: (siteId: string) => Promise<boolean>;
    /** Stored-history revision of a range; defaults to `readMobileHistoryRevision`. */
    readHistoryRevision?: (siteId: string, start: Date, end: Date) => Promise<string>;
}

export type SitePageDataResult =
    | { status: 'unauthorized' }
    | { status: 'auth-failure' }
    | { status: 'not-found' }
    | { status: 'needs-setup'; siteId: string }
    | ({ status: 'ready' } & SiteBillingData);

export interface SitePageDataOptions {
    /** The selected tab. Each tab reads only what it shows; defaults to the bill. */
    view?: SiteTabId;
}

interface AuthorizedSitesOptions {
    includeJson?: boolean;
}

export class SiteService {
    constructor(private deps: SiteServiceDeps) { }

    async getAuthorizedSites(options?: AuthorizedSitesOptions): Promise<Site[]> {
        if (this.deps.siteAuthToken) {
            const decoded = verifySiteToken(this.deps.siteAuthToken);
            if (!decoded?.sub) throw new Error('Unauthorized: Invalid site token');
            const [revoked, authState] = await Promise.all([
                decoded.sid ? isSessionRevoked(decoded.sid) : Promise.resolve(false),
                this.getAuthState(decoded.sub),
            ]);
            if (revoked) throw new Error('Unauthorized: Revoked session');
            const rejection = validateSessionAgainstAuthState(
                { sub: decoded.sub, sv: decoded.sv, orig_iat: decoded.orig_iat },
                authState
            );
            if (rejection) {
                logSessionRejection(rejection, decoded.sub);
                if (rejection === 'revoked-session') {
                    throw new Error('Unauthorized: Revoked session');
                }
                throw new Error('Unauthorized: Revoked or inactive user');
            }
            // Close stale claims: derive site membership from the DB, not the JWT.
            // The user-scoped query already returns the rows, so no second read.
            return this.deps.siteRepo.getSitesForUser(decoded.sub, { includeJson: options?.includeJson });
        }

        if (!this.deps.teslaClient) throw new Error('Unauthorized: No authentication provided');
        const authorizedSiteIds = await this.fetchSitesFromApi();
        if (authorizedSiteIds.size === 0) return [];
        return this.deps.siteRepo.getSitesByIds([...authorizedSiteIds], { includeJson: options?.includeJson });
    }

    async loadSitePageData(siteId: string, queryDate?: string, options: SitePageDataOptions = {}): Promise<SitePageDataResult> {
        const view = options.view ?? DEFAULT_SITE_TAB;
        const hasAccess = await timePageStage('siteAccessMs', () => this.deps.verifyAccess
            ? this.deps.verifyAccess(siteId)
            : this.validateSiteAccess(siteId));
        if (!hasAccess) {
            return { status: 'unauthorized' };
        }

        const siteRepo = this.deps.siteRepo;

        // Fast path: use the cached site config and check hasData in parallel; only load
        // uncached Tesla tokens and construct the importer when recovery is actually needed.
        const initialEnergyRepo = this.deps.energyRepo || createEnergyRepo('UTC');
        const [initialSite, initialHasData] = await Promise.all([
            timePageStage('siteConfigMs', () => siteRepo.getSite(siteId)),
            timePageStage('hasDataMs', () => initialEnergyRepo.hasData(siteId)),
        ]);
        let hasData = initialHasData;
        let finalSite = initialSite;

        if (!initialSite || !hasData) {
            const teslaTokenRepo = this.deps.teslaTokenRepo || new TeslaTokenRepo();
            let site = await siteRepo.getSite(siteId, { includeTokens: true });
            const energyRepo = this.deps.energyRepo || createEnergyRepo(site?.timezone ?? 'UTC');

            const accessToken = site?.access_token;
            const refreshToken = site?.refresh_token;

            // The selected Tesla connection's member, which can differ from the legacy owner.
            const ownerId = site?.token_owner_id ?? undefined;
            const handlers = ownerId ? teslaTokenRepo.getLockedUserRefreshHandler(ownerId) : null;
            // Tokens are absent when the site row is missing or the user has no
            // stored credentials. We still build the client and attempt ensureSite:
            // the empty token earns a 401 -> TeslaAuthError -> the 'auth-failure'
            // status below, which is the page's re-auth prompt. Intentional, not
            // accidental — do not "fix" by short-circuiting before ensureSite
            // (tests pin that the recovery attempt happens).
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

            const teslaClient = this.deps.teslaClientCreator
                ? this.deps.teslaClientCreator(config)
                : new TeslaClient(config);

            const importer = this.deps.importerCreator
                ? this.deps.importerCreator(teslaClient)
                : new Importer(teslaClient);

            try {
                if (!site) {
                    console.log(`[SitePageData] Site ${siteId} missing in DB, running ensureSite...`);
                    const ensureResult = await importer.ensureSite(siteId);
                    if (ensureResult) {
                        site = ensureResult;
                    }
                }
            } catch (error) {
                console.error('Failed to ensure site:', error);
                if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
                    console.log('Returning auth-failure due to auth failure...');
                    return { status: 'auth-failure' };
                }

                hasData = await energyRepo.hasData(siteId);
                if (!hasData) {
                    throw error;
                }
            }

            if (!hasData && site) {
                try {
                    await importer.ensureSite(siteId);
                } catch (error) {
                    console.error('Failed to ensure site on ghost-site recovery:', error);
                    if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
                        return { status: 'auth-failure' };
                    }
                    throw error;
                }
            }

            finalSite = await siteRepo.getSite(siteId);
        }

        if (!finalSite) {
            return { status: 'not-found' };
        }

        if (!hasData && !finalSite.billing_start_day_confirmed_at) {
            return { status: 'needs-setup', siteId };
        }

        const billing = await timePageStage('siteBillingMs', () => loadSiteBilling(finalSite, queryDate, {
            includeUsage: view === 'bill',
            energyRepo: this.deps.energyRepo,
            readHistoryRevision: this.deps.readHistoryRevision,
        }));
        return { status: 'ready', ...billing };
    }

    async validateSiteAccess(siteId: string): Promise<boolean> {
        if (this.deps.siteAuthToken) {
            const decoded = verifySiteToken(this.deps.siteAuthToken);
            if (!decoded?.sub) return false;
            const [revoked, authState] = await Promise.all([
                decoded.sid ? isSessionRevoked(decoded.sid) : Promise.resolve(false),
                this.getAuthState(decoded.sub),
            ]);
            if (revoked) return false;
            const rejection = validateSessionAgainstAuthState(
                { sub: decoded.sub, sv: decoded.sv, orig_iat: decoded.orig_iat },
                authState
            );
            if (rejection || !authState) {
                logSessionRejection(rejection ?? 'missing-account', decoded.sub);
                return false;
            }
            const userSites = await this.deps.siteRepo.getSitesForUser(decoded.sub);
            const allowed = userSites.some(s => s.id === siteId);
            if (!allowed) logSessionRejection('site-not-assigned', decoded.sub);
            return allowed;
        }

        if (this.deps.teslaClient) {
            console.log(`[SiteService] Validating access for ${siteId} against API...`);
            try {
                const authorizedIds = await this.fetchSitesFromApi();
                return authorizedIds.has(siteId);
            } catch (err) {
                console.error(`[SiteService] Failed to validate site access via API:`, err);
                return false;
            }
        }

        if (!this.deps.siteAuthToken) logSessionRejection('missing-cookie');
        return false;
    }

    private async getAuthState(userId: string): Promise<UserAuthState | null> {
        const resolveAuthState = this.deps.getAuthState;
        if (resolveAuthState) return resolveAuthState(userId);
        return accountOps.getAuthState(userId);
    }

    private async fetchSitesFromApi(): Promise<Set<string>> {
        if (!this.deps.teslaClient) {
            throw new Error('Internal Error: Attempted to fetch from API without Tesla Client');
        }
        const products = await this.deps.teslaClient.getProducts();
        const teslaIds = products
            .filter(p => p.energy_site_id !== undefined && p.energy_site_id !== null)
            .map(p => p.energy_site_id!.toString());
        return new Set(await this.deps.siteRepo.getSiteIdsForTeslaIds(teslaIds));
    }
}
