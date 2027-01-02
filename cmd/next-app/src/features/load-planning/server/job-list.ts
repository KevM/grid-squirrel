import type { PoolClient } from 'pg';
import type { SiteLoadProfile } from '../domain/jobs';

// Explicit reordering touches every job. Inserting and deleting only move positions.
export async function applyJobOrder(
    client: PoolClient, siteId: string, ids: readonly string[],
    action: 'compact' | 'shift' | 'reorder', start = 0,
) {
    if (!ids.length) return;
    await client.query(
        `UPDATE "SiteLoadProfile" AS job
         SET sort_order = positions.ordinality::integer - 1 + $3
             ${action === 'reorder' ? ', updated_at = now()' : ''}
         FROM unnest($2::text[]) WITH ORDINALITY AS positions(id, ordinality)
         WHERE job.site_id = $1 AND job.id = positions.id
             ${action === 'compact' ? 'AND job.sort_order <> positions.ordinality - 1 + $3' : ''}`,
        [siteId, ids, start],
    );
}

async function setFlag(client: PoolClient, siteId: string, id: string, flag: 'is_selected' | 'is_last_ev') {
    await client.query(
        `UPDATE "SiteLoadProfile" SET ${flag} = true, updated_at = now() WHERE site_id = $1 AND id = $2`,
        [siteId, id],
    );
}

export async function selectJob(client: PoolClient, siteId: string, target: SiteLoadProfile) {
    // Clear before assigning to respect the site's two partial unique indexes.
    const flags = ['is_selected', 'is_last_ev'] as const;
    for (const flag of flags) {
        if (flag === 'is_last_ev' && target.kind !== 'car') continue;
        await client.query(`UPDATE "SiteLoadProfile" SET ${flag} = false WHERE site_id = $1 AND ${flag} = true`, [siteId]);
        await setFlag(client, siteId, target.id, flag);
    }
}

export async function restoreJobSelection(
    client: PoolClient, siteId: string, deleted: SiteLoadProfile, remaining: readonly SiteLoadProfile[],
) {
    const selected = deleted.isSelected ? remaining[0] : remaining.find(row => row.isSelected);
    if (deleted.isSelected && selected) await setFlag(client, siteId, selected.id, 'is_selected');
    if (!deleted.isLastEv) return;
    const car = selected?.kind === 'car' ? selected : remaining.find(row => row.kind === 'car');
    if (car) await setFlag(client, siteId, car.id, 'is_last_ev');
}
