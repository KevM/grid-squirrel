import type { PoolClient } from 'pg';
import { RESERVE_CHECK_SUPERSEDED } from '@/features/battery-saver/server/reserve-checks';
import { usableTeslaConnectionSql } from '@/lib/tesla-refresh-outcome';

// The status transition schedules readback in the same transaction. A prior
// start confirmation cannot stand in for the restore. Historical holds
// predating verification have neither a scheduled check nor an outcome.
// Exhausted checks only retry within 24 hours and while the site still has
// a usable Tesla grant, so an old manual reserve change or disconnected
// Tesla account cannot permanently block account deletion.
export async function needsReserveReadback(client: PoolClient, sitesNeedingRestore: string[]): Promise<boolean> {
    if (!sitesNeedingRestore.length) return false;
    const pending = await client.query<{ id: string }>(`
        SELECT h.id FROM "BatteryHold" h
        WHERE h.site_id = ANY($1::text[]) AND h.status = 'restored'
          AND (
            h.verify_due_at IS NOT NULL
            OR (
              (h.verify_attempts > 0 OR h.verify_result IS NOT NULL)
              AND h.restored_at >= now() - interval '24 hours'
              AND EXISTS (
                SELECT 1 FROM "SiteMember" m JOIN "User" u ON u.id = m.user_id
                WHERE m.site_id = h.site_id AND m.access_suspended_at IS NULL AND ${usableTeslaConnectionSql()}
              )
            )
          )
          AND h.verify_result IS DISTINCT FROM 'confirmed'
          AND NOT ${RESERVE_CHECK_SUPERSEDED}
        ORDER BY h.id FOR UPDATE OF h
    `, [sitesNeedingRestore]);
    if (!pending.rows.length) return false;
    // A user retry after exhausted checks requests one more read, never
    // another write. Leave existing deadlines, owners and evidence intact.
    await client.query(`
        UPDATE "BatteryHold" SET verify_due_at = clock_timestamp()
        WHERE id = ANY($1::bigint[]) AND verify_due_at IS NULL AND verify_owner IS NULL
    `, [pending.rows.map(row => row.id)]);
    return true;
}
