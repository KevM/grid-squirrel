import { pool, type Site } from './db';
import { syncLiveFieldsInSiteCache } from './site-config/cache';

interface ImportLockClaim {
    siteId: string;
    lockId: string;
    lockDurationMs?: number;
    force?: boolean;
    minIntervalMs?: number;
}

// Import and live claims are independent. Each has its own owner and release condition.
export class SiteRefreshRepo {
    /** One narrow row for the fast foreground path; no tariff tree or site JSON. */
    async getLiveRefreshState(siteId: string): Promise<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'> | undefined> {
        const { rows } = await pool.query<Pick<Site, 'id' | 'last_live_refresh_at' | 'live_status_cache'>>(`
            SELECT id, last_live_refresh_at, live_status_cache
            FROM "Site"
            WHERE id = $1
        `, [siteId]);
        return rows[0];
    }

    async acquireImportLock(params: ImportLockClaim): Promise<boolean> {
        return await this.acquireImportLockWithPrevious(params) !== null;
    }

    /** Capture the previous stamp while acquiring the same row, so restoring it cannot erase another import's success. */
    async acquireImportLockWithPrevious(params: ImportLockClaim): Promise<{ previousImportAt: number | null } | null> {
        const { siteId, lockId, lockDurationMs = 60000, force = false, minIntervalMs = 0 } = params;
        const now = Date.now();
        const { rows } = await pool.query<{ last_import_at: string | null }>(`
            WITH previous AS MATERIALIZED (
                SELECT id, last_import_at
                FROM "Site"
                WHERE id = $4
                  AND ($5::boolean OR (
                      (import_lock_id IS NULL OR import_lock_expires < $3)
                      AND (last_import_at IS NULL OR $3 - last_import_at >= $6)
                  ))
                FOR UPDATE
            )
            UPDATE "Site" AS s
            SET import_lock_id = $1, import_lock_expires = $2, last_import_at = $3
            FROM previous p WHERE s.id = p.id
            RETURNING p.last_import_at
        `, [lockId, now + lockDurationMs, now, siteId, force, minIntervalMs]);
        const previous = rows[0];
        return previous ? { previousImportAt: previous.last_import_at === null ? null : Number(previous.last_import_at) } : null;
    }

    /**
     * Pass `restoreLastImportAt` to undo this attempt's stamp as well. The lock id
     * guards it: an attempt that lost its lock leaves the new holder's stamp alone.
     */
    async releaseImportLock(siteId: string, lockId: string, restoreLastImportAt?: number | null): Promise<boolean> {
        if (restoreLastImportAt !== undefined) {
            const restored = await pool.query(`
                UPDATE "Site"
                SET import_lock_id = NULL, import_lock_expires = 0, last_import_at = $3
                WHERE id = $1 AND import_lock_id = $2
            `, [siteId, lockId, restoreLastImportAt]);
            return (restored.rowCount ?? 0) > 0;
        }

        const result = await pool.query(`
            UPDATE "Site"
            SET import_lock_id = NULL, import_lock_expires = 0
            WHERE id = $1 AND import_lock_id = $2
        `, [siteId, lockId]);
        return (result.rowCount ?? 0) > 0;
    }

    /**
     * Atomically claim the right to refresh a site's live status across
     * serverless instances, using last_live_claim_at as a dedicated claim
     * marker so last_live_refresh_at is kept separate and only updated when
     * live_status_cache is actually written. Returns false when another
     * instance refreshed or claimed within minIntervalMs.
     */
    async claimLiveRefresh(siteId: string, nowMs: number, minIntervalMs: number): Promise<boolean> {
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
    async releaseLiveRefreshClaim(siteId: string, claimMs: number, previousMs: number | null): Promise<void> {
        const result = await pool.query(`
            UPDATE "Site"
            SET last_live_claim_at = $1
            WHERE id = $2 AND last_live_claim_at = $3
        `, [previousMs, siteId, claimMs]);
        if ((result.rowCount ?? 0) > 0) {
            syncLiveFieldsInSiteCache(siteId, { last_live_claim_at: previousMs ?? undefined });
        }
    }


    async getImportStatus(siteId: string): Promise<{ isImporting: boolean; lastImportAt: number }> {
        const res = await pool.query('SELECT import_lock_id, import_lock_expires, last_import_at FROM "Site" WHERE id = $1', [siteId]);
        if (res.rows.length === 0) {
            return { isImporting: false, lastImportAt: 0 };
        }
        const row = res.rows[0];
        const now = Date.now();
        const isImporting = !!(row.import_lock_id && Number(row.import_lock_expires) >= now);
        const lastImportAt = row.last_import_at ? Number(row.last_import_at) : 0;
        return { isImporting, lastImportAt };
    }

    async updateLiveStatusCache(siteId: string, status: unknown, fetchedAt: number): Promise<void> {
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
}
