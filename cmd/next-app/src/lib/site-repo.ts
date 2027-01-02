import * as history from './history-maintenance';
export type { GapHealSite, SiteHistoryOverview } from './history-maintenance';
import { invalidateSiteConfig, readSiteConfigs } from './site-config/cache';
import type { SiteQueryOptions } from './site-config/store';
export type { SiteQueryOptions } from './site-config/store';
import { rememberPausedAlias } from './history-archive/paused-alias';
import * as directory from './site-config/directory';
export { userSitesPredicate, type SiteSummary } from './site-config/directory';
import { pool, SiteWithTariffs } from './db';
import { UPSERT_SITE_SQL } from './site-upsert-sql';
import { SiteMembershipLifecycle } from './site-membership-lifecycle';

export class SiteRepo {
    private readonly membership = new SiteMembershipLifecycle(id => this.invalidateCache(id));

    // === Queries ===
    // A different account can rediscover a retired Tesla alias. A fresh
    // history boundary by itself says nothing about this viewer's past.
    async isReturningSetup(siteId: string, accountId: string): Promise<boolean> {
        const { rows } = await pool.query(`
            SELECT 1 FROM "Site" s
            JOIN "LegacyCutoffAccount" c ON c.account_id = s.created_by_user_id
            WHERE s.id = $1 AND c.account_id = $2 AND c.activated_at IS NOT NULL
              AND s.fresh_history_start >= c.activated_at AND s.legacy_retired_at IS NULL
        `, [siteId, accountId]);
        return rows.length > 0;
    }

    getSiteIdsForUser(userId: string) {
        return directory.getSiteIdsForUser(userId);
    }

    getSitesForUser(userId: string, options?: SiteQueryOptions) {
        return directory.getSitesForUser(userId, options);
    }

    getPowerwallsForUser(userId: string) {
        return directory.getPowerwallsForUser(userId);
    }

    getSiteSummariesForUser(userId: string) {
        return directory.getSiteSummariesForUser(userId);
    }

    getSitesByIds(siteIds: string[], options?: SiteQueryOptions) {
        return directory.getSitesByIds(siteIds, options);
    }

    getSiteSummariesByIds(siteIds: string[]) {
        return directory.getSiteSummariesByIds(siteIds);
    }

    pausedSiteIds(ids: string[]) {
        return directory.pausedSiteIds(ids);
    }

    getSiteIdsForTeslaIds(teslaIds: string[]) {
        return directory.getSiteIdsForTeslaIds(teslaIds);
    }

    repairConnection(siteId: string): Promise<string | null> {
        return this.membership.repairConnection(siteId);
    }

    repairAllConnections(): Promise<number> {
        return this.membership.repairAllConnections();
    }

    suspendMember(siteId: string, userId: string, teslaId: string, observed: Date) {
        return this.membership.suspendMember(siteId, userId, teslaId, observed);
    }

    touchMember(siteId: string, userId: string, teslaId: string, fetchedAt: Date, confirmedProvisionalAlias = false): Promise<boolean> {
        return this.membership.touchMember(siteId, userId, teslaId, fetchedAt, confirmedProvisionalAlias);
    }

    /** A fresh-site placeholder survives a failed tariff import, so the next login can finish it. */
    async needsInitialImport(siteId: string): Promise<boolean> {
        const { rows } = await pool.query<{ missing: boolean }>(`
            SELECT NOT EXISTS (SELECT 1 FROM "Tariff" WHERE site_id = $1 AND is_current) AS missing
            FROM "Site" WHERE id = $1`, [siteId]);
        return rows[0]?.missing === true;
    }

    removeMemberIfMissing(siteId: string, userId: string, teslaId: string, fetchedAt: Date): Promise<boolean> {
        return this.membership.removeMemberIfMissing(siteId, userId, teslaId, fetchedAt);
    }

    removePausedPlaceholder(siteId: string, userId: string, fetchedAt: Date, teslaId = siteId): Promise<boolean> {
        return this.membership.removePausedPlaceholder(siteId, userId, fetchedAt, teslaId);
    }

    removeDeadMember(siteId: string, userId: string, teslaId: string): Promise<boolean> {
        return this.membership.removeDeadMember(siteId, userId, teslaId);
    }

    async getSitesWithTariffs(siteIds: string[], options?: SiteQueryOptions): Promise<SiteWithTariffs[]> {
        return readSiteConfigs(siteIds, options);
    }

    async getSite(siteId: string, options?: SiteQueryOptions): Promise<SiteWithTariffs | undefined> {
        const results = await this.getSitesWithTariffs([siteId], options);
        return results[0];
    }

    getSiteIds() {
        return directory.getSiteIds();
    }

    getSites(options?: SiteQueryOptions) {
        return directory.getSites(options);
    }

    /**
     * Currency code for a site, extracted from Site.json in SQL so hot paths
     * (TRMNL markup polls) don't transfer the whole EnergySiteInfo blob just
     * to read one field.
     */
    async getSiteCurrencyCode(siteId: string): Promise<string | null> {
        const res = await pool.query(
            `SELECT json -> 'tariff_content_v2' ->> 'currency' AS currency FROM "Site" WHERE id = $1`,
            [siteId]
        );
        return res.rows[0]?.currency ?? null;
    }

    // === Queries ===
    async getSiteJson(siteId: string): Promise<unknown | null> {
        const res = await pool.query('SELECT json FROM "Site" WHERE id = $1', [siteId]);
        if (res.rows.length === 0) return null;
        return res.rows[0].json ?? null;
    }

    // === Commands ===
    async updateSiteBillingDay(siteId: string, day: number) {
        await pool.query('UPDATE "Site" SET billing_start_day = $1, billing_start_day_confirmed_at = now() WHERE id = $2', [day, siteId]);
        this.invalidateCache(siteId);
    }

    async updateSiteTimezoneDisplayMode(siteId: string, mode: 'SITE' | 'BROWSER') {
        await pool.query('UPDATE "Site" SET timezone_display_mode = $1 WHERE id = $2', [mode, siteId]);
        this.invalidateCache(siteId);
    }

    async updateSiteSankeyRenderer(siteId: string, rendererId: string) {
        await pool.query('UPDATE "Site" SET sankey_renderer = $1 WHERE id = $2', [rendererId, siteId]);
        this.invalidateCache(siteId);
    }

    assignSiteToUser(siteId: string, userId: string): Promise<void> {
        return this.membership.assignSiteToUser(siteId, userId);
    }

    removeSitesMissingFromTesla(userId: string, listedTeslaIds: string[], fetchedAt: Date): Promise<string[]> {
        return this.membership.removeSitesMissingFromTesla(userId, listedTeslaIds, fetchedAt);
    }

    purgeOrphanedSites(limit = 20): Promise<string[]> {
        return this.membership.purgeOrphanedSites(limit);
    }

    async upsertSite(params: {
        createdByUserId?: string;
        id: string;
        name?: string | null;
        utility?: string | null;
        installed?: Date | string | null;
        timezone?: string | null;
        json?: unknown;
    }): Promise<string | undefined> {
        const name = (params.name && params.name.trim() !== '') ? params.name.trim() : 'Unnamed Site';
        const timezone = (params.timezone && params.timezone.trim() !== '') ? params.timezone.trim() : 'UTC';
        const hasInstalled = params.installed !== undefined && params.installed !== null && params.installed !== '';
        const installed = hasInstalled ? params.installed! : new Date().toISOString();

        const { rows } = await pool.query<{ timezone: string }>(UPSERT_SITE_SQL,
            [params.id, name, params.utility ?? null, installed, timezone, JSON.stringify(params.json ?? {}), hasInstalled, params.createdByUserId ?? null])
            .catch(async error => {
                const info = params.json;
                const hardware = info && typeof info === 'object' && 'id' in info ? info.id : null;
                await rememberPausedAlias(pool, error, params.id, hardware);
                throw error;
            });
        this.invalidateCache(params.id);
        return rows?.[0]?.timezone;
    }


    // History maintenance queries share the same boundaries as scheduled backfill.
    getSitesForGapHeal(activeSinceMs: number, restoredSinceMs: number) {
        return history.getSitesForGapHeal(pool, activeSinceMs, restoredSinceMs);
    }

    getHistoryBackfillFrom(siteId: string) {
        return history.getHistoryBackfillFrom(pool, siteId);
    }

    setHistoryBackfillFrom(siteId: string, from: Date) {
        return history.setHistoryBackfillFrom(pool, siteId, from);
    }

    setHistoryMigratedAt(siteId: string, at: Date) {
        return history.setHistoryMigratedAt(pool, siteId, at);
    }

    getHistoryOverview() {
        return history.getHistoryOverview(pool);
    }
    // Utility
    invalidateCache(siteId: string) {
        invalidateSiteConfig(siteId);
    }
}
