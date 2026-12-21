import type { Pool, PoolClient } from 'pg';

export function isArchiveErasurePending(error: unknown): boolean {
    return typeof error === 'object' && error !== null && 'code' in error && error.code === 'GS001';
}

/** Run after rollback so the rejected write cannot roll back a newly learned identity.
 * Verification clears the digest and wins if it completes before this update. */
export async function rememberPausedAlias(db: Pool | PoolClient, error: unknown, siteId: string, hardware: unknown) {
    if (!isArchiveErasurePending(error) || typeof hardware !== 'string') return;
    await learnPausedIdentity(db, siteId, hardware);
}

export async function learnPausedIdentity(db: Pool | PoolClient, siteId: string, hardware: string) {
    if (!hardware.trim()) return;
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

// Customer reads only. Keep membership and the Tesla connection available to
// restoration workers. Verification removes the match without rebuilding grants.
export const PAUSED_SITE_IDS = `
    SELECT s.id FROM "ArchiveErasure" e JOIN "Site" s ON (
        s.id = e.site_id
        OR sha256(convert_to(btrim(s.tesla_hardware_id), 'UTF8')) = e.hardware_digest
        OR sha256(convert_to(s.id, 'UTF8')) = ANY(e.alias_digests)
    ) WHERE e.verified_at IS NULL
    UNION
    SELECT m.site_id FROM "ArchiveErasure" e JOIN "SiteMember" m ON (
        m.tesla_energy_site_id = e.site_id
        OR sha256(convert_to(m.tesla_energy_site_id, 'UTF8')) = ANY(e.alias_digests)
    ) WHERE e.verified_at IS NULL`;

// Hardware learned after a home was linked can pause it without recording
// its canonical ID or its members' Tesla IDs in the erasure manifest.
export const PAUSED_LOCAL_IDS = `
    WITH paused AS (${PAUSED_SITE_IDS})
    SELECT id FROM paused
    UNION
    SELECT m.tesla_energy_site_id AS id FROM "SiteMember" m JOIN paused ON paused.id = m.site_id`;

/** Both login modes bind the Tesla product list as $2 and the local Site as s.
 * A different listed ID proves continued membership only with matching hardware. */
export const LISTED_PAUSED_HARDWARE = `EXISTS (
    SELECT 1 FROM unnest($2::text[]) listed(id)
    JOIN "ArchiveErasure" e ON e.verified_at IS NULL
      AND e.hardware_digest = sha256(convert_to(btrim(s.tesla_hardware_id), 'UTF8'))
      AND (listed.id = e.site_id OR sha256(convert_to(listed.id, 'UTF8')) = ANY(e.alias_digests))
)`;

// Both membership modes must keep the original restoration path when a listed
// replacement may refer to a held home. Uses Site s, SiteMember m and listed IDs $2.
export const LISTED_HOLD_REPLACEMENT = `EXISTS (
    SELECT 1 FROM "BatteryHold" h
    JOIN "Site" other ON other.id <> s.id
      AND (other.tesla_hardware_id = s.tesla_hardware_id
           OR NOT COALESCE(other.tesla_hardware_id ~ '[^[:space:]]', false)
           OR NOT COALESCE(s.tesla_hardware_id ~ '[^[:space:]]', false))
    JOIN "SiteMember" replacement ON replacement.site_id = other.id AND replacement.user_id = m.user_id
    WHERE h.site_id = s.id AND h.status = 'active'
      AND replacement.tesla_energy_site_id = ANY($2::text[])
)`;
