import { pool, type Site } from './db';
import { syncLiveFieldsInSiteCache } from './site-config/cache';

/** One narrow row for the fast foreground path; no tariff tree or site JSON. */
export async function getLiveRefreshState(siteId: string): Promise<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'> | undefined> {
    const { rows } = await pool.query<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'>>(`
        SELECT id, last_live_refresh_at, live_status_cache
        FROM "Site"
        WHERE id = $1
    `, [siteId]);
    return rows[0];
}

/**
 * Atomically claim the right to refresh a site's live status across
 * serverless instances, using last_live_claim_at as a dedicated claim
 * marker so last_live_refresh_at is kept separate and only updated when
 * live_status_cache is actually written. Returns false when another
 * instance refreshed or claimed within minIntervalMs.
 */
export async function claimLiveRefresh(siteId: string, nowMs: number, minIntervalMs: number): Promise<boolean> {
    const result = await pool.query(`
        UPDATE "Site"
        SET last_live_claim_at = $1
        WHERE id = $2
          AND (last_live_claim_at IS NULL OR last_live_claim_at <= $3)
    `, [nowMs, siteId, nowMs - minIntervalMs]);
    const claimed = (result.rowCount ?? 0) > 0;
    if (claimed) {
        syncLiveFieldsInSiteCache(siteId, { last_live_claim_at: nowMs });
    }
    return claimed;
}

/**
 * Undo a claimLiveRefresh after a failed fetch. Compare-and-set on the
 * claim value so a fresher write (e.g. a concurrent force refresh that
 * already called updateLiveStatusCache) is never clobbered.
 */
export async function releaseLiveRefreshClaim(siteId: string, claimMs: number, previousMs: number | null): Promise<void> {
    const result = await pool.query(`
        UPDATE "Site"
        SET last_live_claim_at = $1
        WHERE id = $2 AND last_live_claim_at = $3
    `, [previousMs, siteId, claimMs]);
    if ((result.rowCount ?? 0) > 0) {
        syncLiveFieldsInSiteCache(siteId, { last_live_claim_at: previousMs ?? undefined });
    }
}


export async function updateLiveStatusCache(siteId: string, status: unknown, fetchedAt: number): Promise<void> {
    await pool.query(`
        UPDATE "Site"
        SET live_status_cache = $1, last_live_refresh_at = $2
        WHERE id = $3
    `, [JSON.stringify(status), fetchedAt, siteId]);
    syncLiveFieldsInSiteCache(siteId, {
        live_status_cache: status,
        last_live_refresh_at: fetchedAt,
    });
}
