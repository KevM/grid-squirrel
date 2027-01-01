import { invalidateSiteConfig, readSiteConfigs } from './site-config/cache';
import type { SiteQueryOptions } from './site-config/store';
export type { SiteQueryOptions } from './site-config/store';
import { billingColumnSql } from './utility-service-billing';
import { PAUSED_LOCAL_IDS, PAUSED_SITE_IDS, rememberPausedAlias } from './history-archive/paused-alias';
import { pool, Site, SiteWithTariffs } from './db';
import { latestStoredSampleSql } from './latest-stored-sample-sql';
import { UPSERT_SITE_SQL } from './site-upsert-sql';
import { homeReadMode, readableMembersSql } from './home-membership-access';
import { siteMembershipEnabled } from './site-membership-flag';
import { SiteMembershipLifecycle } from './site-membership-lifecycle';
import { siteAuthLostSql, siteAuthRestoredSql, siteConnectionUserSql } from './site-outage-sql';

interface SiteIdRow {
    id: string;
}

export interface SiteHistoryOverview {
    id: string;
    name: string;
    timezone: string;
    installed: Date;
    owner_email: string | null;
    history_backfill_from: Date | null;
    history_migrated_at: Date | null;
    archived_days: number;
    first_archived_day: Date | null;
    last_archived_day: Date | null;
    last_energy_at: Date | null;
}

function siteColumns(includeJson = false): string {
    return `id, user_id, name, utility, updated, installed, fresh_history_start, timezone, ${billingColumnSql('billing_start_day')}, ${billingColumnSql('billing_start_day_confirmed_at')}, timezone_display_mode, sankey_renderer, last_live_refresh_at, last_live_claim_at, live_status_cache${includeJson ? ', json' : ''}`;
}
const SITE_SUMMARY_COLUMNS = 'id, name';

/** A site as a list or redirect needs it: no tariff tree, live cache or JSON. */
export type SiteSummary = Pick<Site, 'id' | 'name'>;

/** Which sites user `$1` may read; the membership flag picks the source. */
export function userSitesPredicate(): string {
    if (homeReadMode()) return `id IN (SELECT site_id FROM ${readableMembersSql()} allowed WHERE user_id = $1)
        AND id NOT IN (${PAUSED_SITE_IDS})`;
    const membership = siteMembershipEnabled()
        ? 'id IN (SELECT site_id FROM "SiteMember" WHERE user_id = $1)'
        : 'user_id = $1';
    return `${membership} AND id NOT IN (SELECT site_id FROM "SiteMember" WHERE user_id = $1 AND access_suspended_at IS NOT NULL) AND id NOT IN (${PAUSED_SITE_IDS})`;
}

/** A site gap-heal checks, with its owner's last auth outage window. */
export type GapHealSite = { fresh_history_start?: Date | null; id: string; timezone: string; installed: Date; auth_lost_at: Date | null; auth_restored_at: Date | null };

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

    async getSitesForUser(userId: string, options?: SiteQueryOptions): Promise<Site[]> {
        const columns = siteColumns(options?.includeJson);
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`, [userId]);
        return rows as Site[];
    }

    // Site.installed may be the import time. Keep Tesla's system date separate
    // from the Powerwall installation date recorded by the household.
    async getPowerwallsForUser(userId: string) {
        const { rows } = await pool.query<{
            id: string; count: unknown; model: string | null; installed: string | null; systemDate: string | null;
        }>(`
            SELECT id, json -> 'battery_count' AS count, json #>> '{components,battery_type}' AS model,
                   json ->> 'installation_date' AS "systemDate",
                   (SELECT install_date::text FROM "SiteSystemCost"
                    WHERE site_id = "Site".id AND component = 'powerwall') AS installed
            FROM "Site" WHERE ${userSitesPredicate()}
        `, [userId]);
        return rows;
    }

    /** The user's sites as id and name only, in getSitesForUser's order. */
    async getSiteSummariesForUser(userId: string): Promise<(SiteSummary & { readOnly?: boolean })[]> {
        const sql = homeReadMode()
            ? `SELECT s.id, s.name, allowed.read_only AS "readOnly"
               FROM "Site" s JOIN ${readableMembersSql()} allowed ON allowed.site_id=s.id
               WHERE allowed.user_id=$1 AND s.id NOT IN (${PAUSED_SITE_IDS}) ORDER BY s.id`
            : `SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`;
        const { rows } = await pool.query<SiteSummary & { readOnly?: boolean }>(sql, [userId]);
        return rows;
    }

    /** Rows for an already-authorized ID set; IDs with no row are dropped. Empty set = no query. */
    async getSitesByIds(siteIds: string[], options?: SiteQueryOptions): Promise<Site[]> {
        if (siteIds.length === 0) return [];
        const columns = siteColumns(options?.includeJson);
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
        return rows as Site[];
    }

    /** The given sites as id and name only; IDs with no site row are absent. */
    async getSiteSummariesByIds(siteIds: string[]): Promise<SiteSummary[]> {
        if (siteIds.length === 0) return [];
        const { rows } = await pool.query<SiteSummary>(`SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
        return rows;
    }

    async pausedSiteIds(ids: string[]): Promise<string[]> {
        if (!ids.length) return [];
        const { rows } = await pool.query<SiteIdRow>(
            `SELECT id FROM (${PAUSED_LOCAL_IDS}) paused WHERE id = ANY($1::text[])
             UNION
             -- Failed lookups may have no local Site row yet.
             SELECT listed.id FROM unnest($1::text[]) AS listed(id)
             JOIN "ArchiveErasure" e ON e.verified_at IS NULL AND (
                 e.site_id = listed.id OR sha256(convert_to(listed.id, 'UTF8')) = ANY(e.alias_digests)
             )`, [ids]);
        return rows.map(row => row.id);
    }

    /** Legacy no-JWT callers prove access with Tesla's product list. */
    async getSiteIdsForTeslaIds(teslaIds: string[]): Promise<string[]> {
        if (teslaIds.length === 0) return [];
        const { rows } = await pool.query<SiteIdRow>(`
            SELECT DISTINCT site_id AS id FROM "SiteMember"
            WHERE tesla_energy_site_id = ANY($1::text[]) AND access_suspended_at IS NULL AND site_id NOT IN (${PAUSED_SITE_IDS})
        `, [teslaIds]);
        return rows.map(row => row.id);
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

    async getSiteIds(): Promise<string[]> {
        const { rows } = await pool.query<SiteIdRow>('SELECT id FROM "Site"');
        return rows.map((r) => r.id);
    }

    /**
     * Sites in recent use or whose last auth outage ended recently, whose owner
     * can still call Tesla (active, has a
     * refresh token, not revoked), least recently imported first so a
     * time-bounded gap heal round-robins across runs. "In use" means a live
     * status refresh since `activeSinceMs`: only demand paths set it (web,
     * mobile, TRMNL markup, active battery holds), never the heal itself.
     * A restore since `restoredSinceMs` also qualifies an idle site, provided
     * the last recorded outage ended and the account is currently active.
     */
    async getSitesForGapHeal(activeSinceMs: number, restoredSinceMs: number): Promise<GapHealSite[]> {
        const lost = siteAuthLostSql();
        const restored = siteAuthRestoredSql();
        const { rows } = await pool.query<GapHealSite>(`
            SELECT s.id, s.timezone, s.installed, s.fresh_history_start, ${lost} AS auth_lost_at, ${restored} AS auth_restored_at
            FROM "Site" s
            LEFT JOIN "User" u ON u.id = ${siteConnectionUserSql()}
            WHERE u.is_active = true
              AND u.refresh_token IS NOT NULL
              AND u.auth_status IS DISTINCT FROM 'revoked'
              AND (u.tesla_refresh_state = 'ready'
                   -- An expired lease is a dead worker: healing reaches the
                   -- refresh path that recovers it.
                   OR (u.tesla_refresh_state = 'in_flight' AND u.refresh_lock_expires <= $3))
              AND (s.last_live_refresh_at >= $1
                   OR (u.auth_status = 'active'
                       AND ${lost} IS NOT NULL
                       AND ${restored} > ${lost}
                       AND ${restored} >= to_timestamp($2::double precision / 1000)))
            ORDER BY s.last_import_at ASC NULLS FIRST, s.id
        `, [activeSinceMs, restoredSinceMs, Date.now()]);
        return rows;
    }

    async getSites(options?: SiteQueryOptions): Promise<Site[]> {
        const columns = siteColumns(options?.includeJson);
        const { rows } = await pool.query(`SELECT ${columns} FROM "Site"`);
        return rows as Site[];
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


    /**
     * First site-local day worth backfilling from Tesla. `installed` is the
     * hardware install; the days before utility provisioning never have data.
     * Kept out of siteColumns: only history backfill reads it.
     */
    async getHistoryBackfillFrom(siteId: string): Promise<Date | null> {
        const { rows } = await pool.query<{ history_backfill_from: Date | null }>(
            'SELECT history_backfill_from FROM "Site" WHERE id = $1',
            [siteId]
        );
        return rows[0]?.history_backfill_from ?? null;
    }

    async setHistoryBackfillFrom(siteId: string, from: Date): Promise<void> {
        await pool.query(`
            UPDATE "Site"
            SET history_backfill_from = $2
            WHERE id = $1 AND (history_backfill_from IS NULL OR history_backfill_from < $2)
        `, [siteId, from]);
    }

    /** Stamped by scripts/migrate-site-history.ts after a complete --apply run. */
    async setHistoryMigratedAt(siteId: string, at: Date): Promise<void> {
        await pool.query('UPDATE "Site" SET history_migrated_at = $2 WHERE id = $1', [siteId, at]);
    }

    /**
     * Admin view of each site's history migration: owner, migration marker,
     * compact-archive coverage and latest energy sample. Ordered as the
     * migration's work queue: unmigrated sites with data in the last 7 days
     * first, then unmigrated sites gone quiet, then migrated sites; oldest
     * install first within each group. The archive aggregate reads only the
     * (site_id, day_start) primary key, never the archive payloads; the latest
     * sample (raw rows or day records) is two index lookups per site.
     */
    async getHistoryOverview(): Promise<SiteHistoryOverview[]> {
        const { rows } = await pool.query<SiteHistoryOverview>(`
            SELECT s.id, s.name, s.timezone, s.installed, COALESCE(u.email, u.tesla_email) AS owner_email,
                s.history_backfill_from, s.history_migrated_at,
                COALESCE(a.archived_days, 0)::int AS archived_days,
                a.first_archived_day, a.last_archived_day, e.last_energy_at
            FROM "Site" s
            LEFT JOIN "User" u ON u.id = s.tesla_connection_user_id
            LEFT JOIN (
                SELECT site_id, count(*) AS archived_days,
                    min(day_start) AS first_archived_day, max(day_start) AS last_archived_day
                FROM "EnergyDayArchive" WHERE status IS DISTINCT FROM 'empty' GROUP BY site_id
            ) a ON a.site_id = s.id
            LEFT JOIN LATERAL (SELECT ${latestStoredSampleSql('s.id')} AS last_energy_at) e ON true
            ORDER BY s.history_migrated_at IS NOT NULL,
                (e.last_energy_at >= now() - interval '7 days') IS NOT TRUE,
                s.installed ASC, s.id
        `);
        return rows;
    }

    // Utility
    invalidateCache(siteId: string) {
        invalidateSiteConfig(siteId);
    }
}
