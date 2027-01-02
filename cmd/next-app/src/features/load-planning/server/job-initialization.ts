import type { Pool, PoolClient } from 'pg';
import { STARTER_LOAD_PROFILES } from '@/features/load-planning/domain/job-catalog';
import { withTransaction } from '@/lib/pg-transaction';
import { insertJob, JOINED_JOB_COLUMNS, mapRow, readOrdered, type RawSiteLoadProfileRow } from './job-storage';
import type { SiteLoadProfile } from '../domain/jobs';

type SeedState = { load_profiles_seeded_at: Date | string | null };

// Every list mutation takes this lock before reading positions or changing defaults.
export async function lockJobList(client: PoolClient, siteId: string) {
    const { rows } = await client.query<SeedState>(
        'SELECT load_profiles_seeded_at FROM "Site" WHERE id = $1 FOR UPDATE', [siteId],
    );
    return rows.at(0);
}

export async function initializeJobs(client: PoolClient, siteId: string, mode: 'starter' | 'explicit') {
    const site = await lockJobList(client, siteId);
    if (!site) return false;
    if (site.load_profiles_seeded_at !== null) return true;
    if (mode === 'starter') {
        for (const seed of STARTER_LOAD_PROFILES) await insertJob(client, siteId, seed, true);
    }
    await client.query('UPDATE "Site" SET load_profiles_seeded_at = now() WHERE id = $1', [siteId]);
    return true;
}

export async function listOrSeed(db: Pool, siteId: string): Promise<SiteLoadProfile[]> {
    // A seeded site with no jobs still returns the left-hand site row.
    const { rows } = await db.query<SeedState & Partial<RawSiteLoadProfileRow>>(
        `SELECT s.load_profiles_seeded_at, ${JOINED_JOB_COLUMNS}
         FROM "Site" s LEFT JOIN "SiteLoadProfile" p ON p.site_id = s.id
         WHERE s.id = $1 ORDER BY p.sort_order ASC, p.created_at ASC`,
        [siteId],
    );
    if (!rows.length) return [];
    if (rows[0].load_profiles_seeded_at !== null) {
        return rows.filter((row): row is SeedState & RawSiteLoadProfileRow => row.id != null).map(mapRow);
    }
    return withTransaction(db, async client =>
        await initializeJobs(client, siteId, 'starter') ? readOrdered(client, siteId) : []);
}
