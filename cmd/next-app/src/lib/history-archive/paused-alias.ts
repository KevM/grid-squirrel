import type { Pool, PoolClient } from 'pg';

export function isArchiveErasurePending(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'GS001';
}

/** Run after rollback so the rejected write cannot roll back a newly learned identity.
 * Verification clears the digest and wins if it completes before this update. */
export async function rememberPausedAlias(db: Pool | PoolClient, error: unknown, siteId: string, hardware: unknown) {
    if (!isArchiveErasurePending(error) || typeof hardware !== 'string' || !hardware.trim()) return;
    await db.query(`
        WITH observed AS (
            SELECT sha256(convert_to($1, 'UTF8')) AS alias_hash,
                   sha256(convert_to(btrim($2), 'UTF8')) AS hardware_hash
        )
        UPDATE "ArchiveErasure" e
        SET hardware_digest = coalesce(e.hardware_digest, observed.hardware_hash),
            alias_digests = CASE WHEN e.hardware_digest IS NULL THEN e.alias_digests
                ELSE array_append(e.alias_digests, observed.alias_hash) END
        FROM observed
        WHERE e.verified_at IS NULL AND (
            -- A known Tesla ID can supply previously missing hardware, never replace it.
            (e.hardware_digest IS NULL AND (e.site_id = $1 OR observed.alias_hash = ANY(e.alias_digests)))
            OR (e.hardware_digest = observed.hardware_hash AND e.site_id <> $1
                AND NOT (observed.alias_hash = ANY(coalesce(e.alias_digests, '{}'::bytea[]))))
        )`,
    [siteId, hardware]);
}
