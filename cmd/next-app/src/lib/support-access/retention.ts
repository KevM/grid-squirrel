import type { PoolClient } from 'pg';

export async function purgeSupportAudits(db: Pick<PoolClient, 'query'>) {
    // Compare scheduled UTC slots, not elapsed request time. A failed statement
    // rolls back the heartbeat too. Replays in the same slot do not advance it.
    const { rows: [result] } = await db.query<{ overdue: boolean; missed: boolean; removed: string }>(`
        WITH previous AS MATERIALIZED (
            SELECT last_slot, date_bin(interval '12 hours', now(),
                timestamptz '2000-01-01 08:21 UTC') AS slot
            FROM public."SupportAuditPurgeClock" WHERE singleton FOR UPDATE
        ), heartbeat AS (
            UPDATE public."SupportAuditPurgeClock" c
            SET last_slot = greatest(p.last_slot, p.slot)
            FROM previous p WHERE c.singleton
            RETURNING p.slot > p.last_slot + interval '12 hours' AS missed
        ), deadline AS MATERIALIZED (
            SELECT EXISTS (
                SELECT 1 FROM public."SupportAccessAudit"
                WHERE deleted_at < now() - interval '2160 hours'
                  AND (preserve_until IS NULL OR preserve_until < now())
            ) AS overdue
        )
        SELECT overdue, coalesce((SELECT missed FROM heartbeat), true) AS missed,
            public.purge_support_audits() AS removed FROM deadline
    `);
    return { overdue: result.overdue, missed: result.missed, removed: Number(result.removed) };
}
