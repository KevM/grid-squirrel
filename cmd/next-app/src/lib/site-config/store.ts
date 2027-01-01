import { pool } from '../db';
import type { SiteWithTariffs, Tariff, TariffSeason } from '../db-types';
import { billingColumnSql } from '../utility-service-billing';
import { effectiveTariffIdSql } from '../effective-tariff-sql';
import { decryptToken } from '../token-crypto';

export interface SiteQueryOptions {
    includeJson?: boolean;
    includeTokens?: boolean;
}

export async function loadSitesFromDB(siteIds: string[], options?: SiteQueryOptions): Promise<SiteWithTariffs[]> {
    const includeLiveCols = Boolean(options?.includeJson || options?.includeTokens);
    const liveCols = includeLiveCols
        ? ', s.last_live_refresh_at, s.last_live_claim_at, s.live_status_cache'
        : '';
    const jsonCol = options?.includeJson ? ', s.json' : '';
    const tokenCols = options?.includeTokens ? ', u.id AS token_owner_id, u.access_token, u.refresh_token, u.auth_status, u.fleet_api_base_url, u.tesla_refresh_state, u.refresh_lock_expires' : '';
    const userJoin = options?.includeTokens ? 'LEFT JOIN "User" u ON u.id = s.tesla_connection_user_id' : '';
    // Site-level columns are fetched one row per site, separately from the
    // tariff tree. Selecting them through the Site × Tariff × Season ×
    // Schedule join repeats the wide values (json blob, Tesla tokens,
    // live_status_cache) on every join row, multiplying DB egress by the
    // schedule count on hot paths like the TRMNL markup poll.
    const siteSql = `
        SELECT
            s.id, s.user_id, s.name, s.utility, s.updated, s.installed, s.fresh_history_start,
            s.timezone, ${billingColumnSql('billing_start_day', 's')}, ${billingColumnSql('billing_start_day_confirmed_at', 's')}, s.timezone_display_mode, s.sankey_renderer${liveCols}${jsonCol}${tokenCols}
        FROM "Site" s
        ${userJoin}
        WHERE s.id = ANY($1::text[])
    `;
    const tariffSql = `
        SELECT
            t.id          AS tariff_id,
            t.name        AS tariff_name,
            t.updated     AS tariff_updated,
            t.site_id     AS tariff_site_id,
            ts.id         AS season_id,
            ts.name       AS season_name,
            ts.from_month, ts.from_day, ts.to_month, ts.to_day,
            ts.buy_rate   AS season_buy_rate,
            ts.sell_rate  AS season_sell_rate,
            sch.id        AS schedule_id,
            sch.name      AS schedule_name,
            sch.buy_rate  AS schedule_buy_rate,
            sch.sell_rate AS schedule_sell_rate,
            sch.from_day_of_week, sch.from_hour, sch.from_minute,
            sch.to_day_of_week,   sch.to_hour,  sch.to_minute
        FROM "Tariff" t
        LEFT JOIN "TariffSeason"   ts  ON ts.tariff_id  = t.id
        LEFT JOIN "TariffSchedule" sch ON sch.season_id = ts.id
        WHERE t.site_id = ANY($1::text[]) AND t.id = ${effectiveTariffIdSql('t.site_id')}
    `;
    const [siteRes, tariffRes] = await Promise.all([
        pool.query(siteSql, [siteIds]),
        pool.query(tariffSql, [siteIds]),
    ]);
    return assembleFromRows(siteRes.rows, tariffRes.rows, options);
}

function assembleFromRows(
    siteRows: Record<string, unknown>[],
    tariffRows: Record<string, unknown>[],
    options?: SiteQueryOptions
): SiteWithTariffs[] {
    // Tariff/season IDs are global serial PKs — safe to use as cross-site map keys.
    const siteMap = new Map<string, SiteWithTariffs>();
    const tariffMap = new Map<number, Tariff>();
    const seasonMap = new Map<number, TariffSeason>();

    for (const row of siteRows) {
        const siteId = row.id as string;
        if (siteMap.has(siteId)) continue;
        siteMap.set(siteId, {
            id: siteId,
            user_id: (row.user_id as string | null) ?? null,
            name: row.name as string,
            utility: (row.utility as string | null) ?? null,
            updated: new Date(row.updated as string | Date),
            installed: new Date(row.installed as string | Date),
            fresh_history_start: (row.fresh_history_start as Date | null) ?? null,
            timezone: row.timezone as string,
            billing_start_day: row.billing_start_day as number,
            billing_start_day_confirmed_at: (row.billing_start_day_confirmed_at as Date | null | undefined) ?? null,
            timezone_display_mode: (row.timezone_display_mode as 'SITE' | 'BROWSER') ?? undefined,
            sankey_renderer: (row.sankey_renderer as string) ?? undefined,
            last_live_refresh_at: row.last_live_refresh_at != null ? Number(row.last_live_refresh_at) : undefined,
            last_live_claim_at: row.last_live_claim_at != null ? Number(row.last_live_claim_at) : undefined,
            live_status_cache: row.live_status_cache ?? undefined,
            json: options?.includeJson ? row.json : undefined,
            token_owner_id: options?.includeTokens ? (row.token_owner_id as string | null) ?? null : undefined,
            access_token: options?.includeTokens ? decryptToken((row.access_token as string | null) ?? null, 'access_token', row.token_owner_id as string) : undefined,
            refresh_token: options?.includeTokens ? decryptToken((row.refresh_token as string | null) ?? null, 'refresh_token', row.token_owner_id as string) : undefined,
            tesla_refresh_state: options?.includeTokens ? row.tesla_refresh_state as SiteWithTariffs['tesla_refresh_state'] : undefined,
            refresh_lock_expires: options?.includeTokens ? Number(row.refresh_lock_expires) : undefined,
            auth_status: options?.includeTokens ? (row.auth_status as string | null) ?? null : undefined,
            fleet_api_base_url: options?.includeTokens ? (row.fleet_api_base_url as string | null) ?? null : undefined,
            tariffs: [],
        });
    }

    for (const row of tariffRows) {
        const site = siteMap.get(row.tariff_site_id as string);
        if (!site || row.tariff_id == null) continue;
        const tariffId = Number(row.tariff_id);
        if (!tariffMap.has(tariffId)) {
            const tariff: Tariff = {
                id: tariffId,
                site_id: row.tariff_site_id as string,
                updated: new Date(row.tariff_updated as string | Date),
                name: (row.tariff_name as string | null) ?? null,
                seasons: [],
            };
            tariffMap.set(tariffId, tariff);
            site.tariffs.push(tariff);
        }
        const tariff = tariffMap.get(tariffId)!;

        if (row.season_id == null) continue;
        const seasonId = Number(row.season_id);
        if (!seasonMap.has(seasonId)) {
            const season: TariffSeason = {
                id: seasonId,
                tariff_id: tariffId,
                name: (row.season_name as string | null) ?? null,
                from_month: row.from_month as number,
                from_day: row.from_day as number,
                to_month: row.to_month as number,
                to_day: row.to_day as number,
                buy_rate: row.season_buy_rate as number,
                sell_rate: row.season_sell_rate as number,
                schedules: [],
            };
            seasonMap.set(seasonId, season);
            tariff.seasons!.push(season);
        }
        const season = seasonMap.get(seasonId)!;

        if (row.schedule_id == null) continue;
        season.schedules!.push({
            id: Number(row.schedule_id),
            season_id: seasonId,
            name: (row.schedule_name as string | null) ?? null,
            buy_rate: row.schedule_buy_rate != null ? Number(row.schedule_buy_rate) : null,
            sell_rate: row.schedule_sell_rate != null ? Number(row.schedule_sell_rate) : null,
            from_day_of_week: row.from_day_of_week as number | null,
            from_hour: row.from_hour as number | null,
            from_minute: row.from_minute as number | null,
            to_day_of_week: row.to_day_of_week as number | null,
            to_hour: row.to_hour as number | null,
            to_minute: row.to_minute as number | null,
        });
    }

    return Array.from(siteMap.values());
}
