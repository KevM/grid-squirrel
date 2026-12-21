import type { PoolClient } from 'pg';

export async function purgeSupportAudits(db: Pick<PoolClient, 'query'>) {
    // Check the deadline before the purge removes evidence of a missed run.
    const { rows: [result] } = await db.query<{ overdue: boolean; removed: string }>(`
        WITH deadline AS MATERIALIZED (
            SELECT EXISTS (
                SELECT 1 FROM public."SupportAccessAudit"
                WHERE deleted_at < now() - interval '2160 hours'
                  AND (preserve_until IS NULL OR preserve_until < now())
            ) AS overdue
        )
        SELECT overdue, public.purge_support_audits() AS removed FROM deadline
    `);
    return { overdue: result.overdue, removed: Number(result.removed) };
}
