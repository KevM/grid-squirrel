import { randomUUID } from 'node:crypto';
import type { Pool } from 'pg';
import type { CreateJobInput, SiteLoadProfile, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { withTransaction } from '@/lib/pg-transaction';
import { prepareNewJob, prepareJobUpdate } from './job-input';
import {
    type RawSiteLoadProfileRow,
    SELECT_COLUMNS,
    mapRow,
    insertJob,
    readOrdered,
    clearOtherCalendarDefaults,
    preserveCalendarDefault,
} from './job-storage';
import { initializeJobs, lockJobList } from './job-initialization';
import { SmartShiftJobsNotFoundError } from './job-errors';

export async function createJob(db: Pool, siteId: string, input: CreateJobInput): Promise<SiteLoadProfile> {
    const job = await prepareNewJob(input);
    return withTransaction(db, async client => {
        if (!await initializeJobs(client, siteId, 'explicit')) throw new SmartShiftJobsNotFoundError('Site not found.');
        const existing = await readOrdered(client, siteId);
        const nextOrder = existing.length > 0 ? Math.max(...existing.map(r => r.sortOrder)) + 1 : 0;
        const isSelected = existing.length === 0;
        const isLastEv = job.kind === 'car' && !existing.some(r => r.isLastEv);
        const id = randomUUID();

        const settings = job.carSettings;
        if (settings) {
            const cars = existing.filter(job => job.kind === 'car' && job.carSettings);
            if (!cars.length) settings.isDefaultCalendarCar ??= true;
            else if (!settings.isDefaultCalendarCar) await preserveCalendarDefault(client, siteId, cars);
        }
        if (job.kind === 'car' && settings?.isDefaultCalendarCar) {
            await clearOtherCalendarDefaults(client, siteId, id);
        }
        const row = await insertJob(client, siteId, { ...job, id, sortOrder: nextOrder, isSelected, isLastEv });
        return mapRow(row);
    });
}

export async function updateJob(db: Pool, siteId: string, jobId: string, patch: UpdateJobInput): Promise<SiteLoadProfile> {
    return withTransaction(db, async client => {
        if (!await lockJobList(client, siteId)) throw new SmartShiftJobsNotFoundError();
        const existingRes = await client.query<RawSiteLoadProfileRow>(
            `SELECT ${SELECT_COLUMNS}
             FROM "SiteLoadProfile"
             WHERE site_id = $1 AND id = $2
             FOR UPDATE`,
            [siteId, jobId],
        );
        if (existingRes.rows.length === 0) {
            throw new SmartShiftJobsNotFoundError();
        }
        const current = mapRow(existingRes.rows[0]);

        const job = await prepareJobUpdate(current, patch);
        if (job.kind === 'car' && job.carSettings?.isDefaultCalendarCar) {
            await clearOtherCalendarDefaults(client, siteId, jobId);
        }
        const updatedRes = await client.query<RawSiteLoadProfileRow>(
            `UPDATE "SiteLoadProfile"
             SET name = $3,
                 energy_kwh = $4,
                 duration_hours = $5,
                 car_settings = $6::jsonb,
                 size = $7,
                 action_verb = $8,
                 symbol = $9,
                 updated_at = now()
             WHERE site_id = $1 AND id = $2
             RETURNING ${SELECT_COLUMNS}`,
            [
                siteId,
                jobId,
                job.name,
                job.energyKwh,
                job.durationHours,
                job.carSettings ? JSON.stringify(job.carSettings) : null,
                job.size,
                job.actionVerb,
                job.symbol,
            ],
        );
        return mapRow(updatedRes.rows[0]);
    });
}
