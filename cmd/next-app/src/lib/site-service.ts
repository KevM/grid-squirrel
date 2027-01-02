import { validateSiteSession } from './accounts/validate-session';
import type { Site } from './db';
import type { TeslaClient } from './tesla-client';
import type { UserAuthState } from './user-repo';
import { createEnergyRepo } from './energy-repo-factory';
import { recoverSitePage, type RecoveryDeps } from './site-config/page-recovery';
import { logSessionRejection, timePageStage } from './observability';
import { DEFAULT_SITE_TAB, type SiteTabId } from '@/features/dashboard/domain/site-tabs';
import { loadSiteBilling, type SiteBillingData } from '@/features/billing/server/load-site-billing';

export interface SiteServiceDeps extends RecoveryDeps {
    teslaClient?: Pick<TeslaClient, 'getProducts'>;
    siteAuthToken?: string;
    // DB auth-state resolution (active status + session_version + roles).
    // Defaults to the real accountOps.getAuthState; injectable for tests.
    getAuthState?: (userId: string) => Promise<UserAuthState | null>;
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
            const check = await validateSiteSession(this.deps.siteAuthToken, this.deps.getAuthState);
            if (!check.session) {
                if (check.reason === 'invalid-token') throw new Error('Unauthorized: Invalid site token');
                if (check.reason === 'revoked-session') throw new Error('Unauthorized: Revoked session');
                throw new Error('Unauthorized: Revoked or inactive user');
            }
            // Close stale claims: derive site membership from the DB, not the JWT.
            // The user-scoped query already returns the rows, so no second read.
            return this.deps.siteRepo.getSitesForUser(check.session.userId, { includeJson: options?.includeJson });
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
            const recovery = await recoverSitePage(siteId, hasData, this.deps);
            if (recovery.status === 'auth-failure') return recovery;
            hasData = recovery.hasData;
            // Never pass the credential-bearing recovery row to billing or the page.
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
            const { session } = await validateSiteSession(this.deps.siteAuthToken, this.deps.getAuthState);
            if (!session) return false;
            const siteIds = await this.deps.siteRepo.getSiteIdsForUser(session.userId);
            const allowed = siteIds.includes(siteId);
            if (!allowed) logSessionRejection('site-not-assigned', session.userId);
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
