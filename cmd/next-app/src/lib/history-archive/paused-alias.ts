import type { Pool, PoolClient } from 'pg';

export function isArchiveErasurePending(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'GS001';
}

/** Run after rollback so the rejected write cannot roll back the newly learned alias.
 * Verification clears the digest and wins if it completes before this update. */
export async function rememberPausedAlias(db: Pool | PoolClient, error: unknown, siteId: string, hardware: unknown) {
    if (!isArchiveErasurePending(error) || typeof hardware !== 'string' || !hardware.trim()) return;
    await db.query(`
        UPDATE "ArchiveErasure"
        SET alias_digests = array_append(alias_digests, sha256(convert_to($1, 'UTF8')))
        WHERE verified_at IS NULL AND site_id <> $1
          AND hardware_digest = sha256(convert_to(btrim($2), 'UTF8'))
          AND NOT (sha256(convert_to($1, 'UTF8')) = ANY(coalesce(alias_digests, '{}'::bytea[])))`,
    [siteId, hardware]);
}
