import { pool } from './db';

interface ImportLockClaim {
    siteId: string;
    lockId: string;
    lockDurationMs?: number;
    force?: boolean;
    minIntervalMs?: number;
}

/** Capture the previous stamp while acquiring the same row, so restoring it cannot erase another import's success. */
export async function acquireImportLock(params: ImportLockClaim): Promise<{ previousImportAt: number | null } | null> {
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
export async function releaseImportLock(siteId: string, lockId: string, restoreLastImportAt?: number | null): Promise<boolean> {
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

export async function getImportStatus(siteId: string): Promise<{ isImporting: boolean; lastImportAt: number }> {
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
