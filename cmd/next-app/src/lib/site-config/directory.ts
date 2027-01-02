import { pool } from '../db';
import type { Site } from '../db-types';
import type { SiteQueryOptions } from './store';
import { PAUSED_LOCAL_IDS, PAUSED_SITE_IDS } from '../history-archive/paused-alias';
import { billingColumnSql } from '../utility-service-billing';
import { homeReadMode, readableMembersSql } from '../home-membership-access';
import { siteMembershipEnabled } from '../site-membership-flag';

interface SiteIdRow {
    id: string;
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

// Session issuance, renewal and single-site authorization need only IDs.
// Keep the membership and archive filters identical to full site reads.
export async function getSiteIdsForUser(userId: string): Promise<string[]> {
    const { rows } = await pool.query<SiteIdRow>(
        `SELECT id FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`, [userId],
    );
    return rows.map(row => row.id);
}

export async function getSitesForUser(userId: string, options?: SiteQueryOptions): Promise<Site[]> {
    const columns = siteColumns(options?.includeJson);
    const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`, [userId]);
    return rows as Site[];
}

// Site.installed may be the import time. Keep Tesla's system date separate
// from the Powerwall installation date recorded by the household.
export async function getPowerwallsForUser(userId: string) {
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
export async function getSiteSummariesForUser(userId: string): Promise<(SiteSummary & { readOnly?: boolean })[]> {
    const sql = homeReadMode()
        ? `SELECT s.id, s.name, allowed.read_only AS "readOnly"
           FROM "Site" s JOIN ${readableMembersSql()} allowed ON allowed.site_id=s.id
           WHERE allowed.user_id=$1 AND s.id NOT IN (${PAUSED_SITE_IDS}) ORDER BY s.id`
        : `SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE ${userSitesPredicate()} ORDER BY id`;
    const { rows } = await pool.query<SiteSummary & { readOnly?: boolean }>(sql, [userId]);
    return rows;
}

/** Rows for an already-authorized ID set; IDs with no row are dropped. Empty set = no query. */
export async function getSitesByIds(siteIds: string[], options?: SiteQueryOptions): Promise<Site[]> {
    if (siteIds.length === 0) return [];
    const columns = siteColumns(options?.includeJson);
    const { rows } = await pool.query(`SELECT ${columns} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
    return rows as Site[];
}

/** The given sites as id and name only; IDs with no site row are absent. */
export async function getSiteSummariesByIds(siteIds: string[]): Promise<SiteSummary[]> {
    if (siteIds.length === 0) return [];
    const { rows } = await pool.query<SiteSummary>(`SELECT ${SITE_SUMMARY_COLUMNS} FROM "Site" WHERE id = ANY($1::text[]) ORDER BY id`, [siteIds]);
    return rows;
}

export async function pausedSiteIds(ids: string[]): Promise<string[]> {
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
export async function getSiteIdsForTeslaIds(teslaIds: string[]): Promise<string[]> {
    if (teslaIds.length === 0) return [];
    const { rows } = await pool.query<SiteIdRow>(`
        SELECT DISTINCT site_id AS id FROM "SiteMember"
        WHERE tesla_energy_site_id = ANY($1::text[]) AND access_suspended_at IS NULL AND site_id NOT IN (${PAUSED_SITE_IDS})
    `, [teslaIds]);
    return rows.map(row => row.id);
}

export async function getSiteIds(): Promise<string[]> {
    const { rows } = await pool.query<SiteIdRow>('SELECT id FROM "Site"');
    return rows.map((r) => r.id);
}

export async function getSites(options?: SiteQueryOptions): Promise<Site[]> {
    const columns = siteColumns(options?.includeJson);
    const { rows } = await pool.query(`SELECT ${columns} FROM "Site"`);
    return rows as Site[];
}
