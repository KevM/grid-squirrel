import { SmartShiftJobsRepo, SmartShiftJobsValidationError } from '@/features/load-planning/server/jobs-repo';
import type { CreateJobInput, UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { getCurrentUser } from '@/lib/auth-checks';
import { syncEvCalendarAfterJobChange } from '@/features/ev-calendar/server/job-sync-hook';
import { logEvent } from '@/lib/observability';

type Changes = Omit<Parameters<typeof syncEvCalendarAfterJobChange>[0], 'siteId' | 'memberId'>;

// A failed refresh must not invite a duplicate write after the job mutation committed.
async function refreshCalendar(siteId: string, changes: Changes) {
    try {
        await syncEvCalendarAfterJobChange({ ...changes, siteId, memberId: (await getCurrentUser())?.id });
    } catch {
        logEvent('warn', 'calendar.job_refresh_failed', { siteId });
    }
}

export async function createOrDuplicateJob(
    siteId: string,
    body: Partial<CreateJobInput> & { duplicateFromId?: unknown },
    deferSync: Changes['deferSync'],
) {
    const repo = new SmartShiftJobsRepo();
    if (typeof body.duplicateFromId === 'string' && body.duplicateFromId.trim().length > 0) {
        const sourceId = body.duplicateFromId.trim();
        const jobs = await repo.duplicate(siteId, sourceId);
        if (jobs.some(job => job.id === sourceId && job.kind === 'car')) {
            await refreshCalendar(siteId, { carCountDelta: true, deferSync });
        }
        return { jobs };
    }

    const created = await repo.create(siteId, {
        name: body.name ?? '',
        kind: body.kind as CreateJobInput['kind'],
        energyKwh: body.energyKwh,
        durationHours: body.durationHours,
        carSettings: body.carSettings ?? null,
        size: body.size ?? null,
        actionVerb: body.actionVerb ?? null,
        symbol: body.symbol ?? null,
    });
    if (created.kind === 'car') {
        await refreshCalendar(siteId, { updatedJob: created, carCountDelta: true, deferSync });
    }
    const jobs = await repo.listOrSeed(siteId);
    return { job: created, jobs };
}

export async function changeJobList(siteId: string, body: { orderedIds?: unknown; selectedId?: unknown }) {
    const repo = new SmartShiftJobsRepo();
    if (Array.isArray(body.orderedIds) && body.orderedIds.every(id => typeof id === 'string')) {
        const jobs = await repo.reorder(siteId, body.orderedIds);
        return { jobs };
    }
    if (typeof body.selectedId === 'string' && body.selectedId.trim().length > 0) {
        const jobs = await repo.select(siteId, body.selectedId.trim());
        return { jobs };
    }
    throw new SmartShiftJobsValidationError('Provide orderedIds or selectedId.');
}

export async function updateJob(siteId: string, jobId: string, body: UpdateJobInput) {
    const repo = new SmartShiftJobsRepo();
    const beforeJobs = await repo.listOrSeed(siteId);
    const previousJob = beforeJobs.find(j => j.id === jobId) ?? null;
    const patch: UpdateJobInput = {
        name: body.name,
        energyKwh: body.energyKwh,
        durationHours: body.durationHours,
        carSettings: body.carSettings,
        size: body.size,
        actionVerb: body.actionVerb,
        symbol: body.symbol,
        quickEditCarCharge: body.quickEditCarCharge,
    };
    const job = await repo.update(siteId, jobId, patch);
    if (job.kind === 'car') {
        await refreshCalendar(siteId, {
            previousJob,
            previousJobs: beforeJobs,
            updatedJob: job,
            patch,
        });
    }
    const jobs = await repo.listOrSeed(siteId);
    return { job, jobs };
}

export async function deleteJob(siteId: string, jobId: string) {
    const repo = new SmartShiftJobsRepo();
    const beforeJobs = await repo.listOrSeed(siteId);
    const deletedCar = beforeJobs.find(j => j.id === jobId)?.kind === 'car';
    const jobs = await repo.delete(siteId, jobId);
    if (deletedCar) {
        await refreshCalendar(siteId, { carCountDelta: true });
    }
    return { jobs };
}
