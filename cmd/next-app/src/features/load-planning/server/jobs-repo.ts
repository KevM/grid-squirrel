import { applyJobOrder, restoreJobSelection, selectJob } from './job-list';
import { randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { pool as defaultPool } from '@/lib/db';
import type { CreateJobInput, SiteLoadProfile, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { withTransaction } from '@/lib/pg-transaction';
import { insertJob, preserveCalendarDefault, readOrdered } from './job-storage';
import { listOrSeed, lockJobList } from './job-initialization';
import { createJob, updateJob } from './job-edits';
import { SmartShiftJobsNotFoundError } from './job-errors';
import { SmartShiftJobsValidationError } from './job-input';

export { SmartShiftJobsNotFoundError, SmartShiftJobsValidationError };

function jobIndex(rows: SiteLoadProfile[], id: string) {
    const index = rows.findIndex(row => row.id === id);
    if (index < 0) throw new SmartShiftJobsNotFoundError();
    return index;
}

export class SmartShiftJobsRepo {
    constructor(private readonly db: Pool = defaultPool) {}

    /** Saved jobs in display order, without seeding (for background readers such as calendar sync). */
    async list(siteId: string, client: PoolClient | Pool = this.db): Promise<SiteLoadProfile[]> {
        return readOrdered(client, siteId);
    }

    /**
     * Returns all saved jobs for `siteId`. Seeds the starter jobs once when
     * `Site.load_profiles_seeded_at IS NULL`, then stamps `load_profiles_seeded_at`.
     * Deleting all jobs later returns `[]` without re-seeding.
     */
    async listOrSeed(siteId: string): Promise<SiteLoadProfile[]> {
        return listOrSeed(this.db, siteId);
    }

    async create(siteId: string, input: CreateJobInput): Promise<SiteLoadProfile> {
        return createJob(this.db, siteId, input);
    }

    async update(siteId: string, jobId: string, patch: UpdateJobInput): Promise<SiteLoadProfile> {
        return updateJob(this.db, siteId, jobId, patch);
    }

    private editList(siteId: string, edit: (client: PoolClient, rows: SiteLoadProfile[]) => Promise<void>) {
        return withTransaction(this.db, async client => {
            await lockJobList(client, siteId);
            await edit(client, await readOrdered(client, siteId));
            return readOrdered(client, siteId);
        });
    }

    async delete(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        return this.editList(siteId, async (client, rows) => {
            const target = rows[jobIndex(rows, jobId)];
            await client.query(`DELETE FROM "SiteLoadProfile" WHERE site_id = $1 AND id = $2`, [siteId, jobId]);

            const remaining = rows.filter(r => r.id !== jobId);
            await applyJobOrder(client, siteId, remaining.map(row => row.id), 'compact');
            await restoreJobSelection(client, siteId, target, remaining);
        });
    }

    async duplicate(siteId: string, sourceJobId: string): Promise<SiteLoadProfile[]> {
        return this.editList(siteId, async (client, rows) => {
            const sourceIndex = jobIndex(rows, sourceJobId);
            const source = rows[sourceIndex];
            if (source.carSettings) {
                await preserveCalendarDefault(client, siteId, rows.filter(job => job.kind === 'car' && job.carSettings));
            }
            const copyName = `${source.name} copy`.slice(0, 120);
            const copyId = randomUUID();

            const tail = rows.slice(sourceIndex + 1).map(row => row.id);
            await applyJobOrder(client, siteId, tail, 'shift', sourceIndex + 2);

            const carSettings = source.carSettings ? { ...source.carSettings } : null;
            if (carSettings) delete carSettings.isDefaultCalendarCar;
            await insertJob(client, siteId, {
                ...source, id: copyId, name: copyName, carSettings,
                sortOrder: sourceIndex + 1, isSelected: false, isLastEv: false,
            });
        });
    }

    async reorder(siteId: string, orderedIds: string[]): Promise<SiteLoadProfile[]> {
        return this.editList(siteId, async (client, rows) => {
            const existingIds = new Set(rows.map(r => r.id));
            if (
                orderedIds.length !== rows.length ||
                new Set(orderedIds).size !== orderedIds.length ||
                orderedIds.some(id => !existingIds.has(id))
            ) {
                throw new SmartShiftJobsValidationError('Ordered job ids must match existing jobs.');
            }

            await applyJobOrder(client, siteId, orderedIds, 'reorder');
        });
    }

    async select(siteId: string, jobId: string): Promise<SiteLoadProfile[]> {
        return this.editList(siteId, (client, rows) => selectJob(client, siteId, rows[jobIndex(rows, jobId)]));
    }
}
