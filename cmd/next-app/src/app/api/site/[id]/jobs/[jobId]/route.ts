export const dynamic = 'force-dynamic';

import { NextRequest, NextResponse, after } from 'next/server';
import { verifySiteAccess } from '@/lib/auth-checks';
import { observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import {
    SmartShiftJobsNotFoundError,
    SmartShiftJobsRepo,
    SmartShiftJobsValidationError,
} from '@/features/load-planning/server/jobs-repo';
import type { UpdateJobInput } from '@/features/load-planning/domain/jobs';
import { refreshCalendar } from '../refresh-calendar';
import { buildSmartShiftPresentation } from '@/features/smart-shift/presentation/build-presentation';
import { evaluateSmartShiftForSite } from '@/features/smart-shift/server/evaluate';

const json = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function isJsonContentType(req: NextRequest): boolean {
    const contentType = req.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
    return contentType === 'application/json';
}

export function PATCH(req: NextRequest, context: { params: Promise<{ id: string; jobId: string }> }) {
    return observeRoute('/api/site/[id]/jobs/[jobId]', async () => {
        if (isCrossOriginRequest(req)) {
            return json({ error: 'Cross-origin requests are not allowed' }, 403);
        }
        if (!isJsonContentType(req)) {
            return json({ error: 'Content-Type must be application/json' }, 415);
        }

        const { id: siteId, jobId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        const body = (await req.json().catch(() => null)) as
            | (UpdateJobInput & { kind?: unknown })
            | null;
        if (!body || typeof body !== 'object') {
            return json({ error: 'Invalid request body' }, 400);
        }

        const repo = new SmartShiftJobsRepo();
        try {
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
            if (req.nextUrl.searchParams.get('includeSmartShift') === '1') {
                const model = await evaluateSmartShiftForSite(siteId, {
                    jobPick: jobId,
                    scheduleBackground: fn => after(fn),
                });
                const presentation = model ? buildSmartShiftPresentation(model, { jobId }) : null;
                return json({ job, jobs, model, presentation }, 200);
            }
            return json({ job, jobs }, 200);
        } catch (error) {
            if (error instanceof SmartShiftJobsValidationError) {
                return json({ error: error.message }, 400);
            }
            if (error instanceof SmartShiftJobsNotFoundError) {
                return json({ error: error.message }, 404);
            }
            throw error;
        }
    })(req);
}

export function DELETE(req: NextRequest, context: { params: Promise<{ id: string; jobId: string }> }) {
    return observeRoute('/api/site/[id]/jobs/[jobId]', async () => {
        if (isCrossOriginRequest(req)) {
            return json({ error: 'Cross-origin requests are not allowed' }, 403);
        }

        const { id: siteId, jobId } = await context.params;
        setLogContext({ siteId });
        if (!(await verifySiteAccess(siteId))) {
            return json({ error: 'Unauthorized' }, 401);
        }

        const repo = new SmartShiftJobsRepo();
        try {
            const beforeJobs = await repo.listOrSeed(siteId);
            const deletedCar = beforeJobs.find(j => j.id === jobId)?.kind === 'car';
            const jobs = await repo.delete(siteId, jobId);
            if (deletedCar) {
                await refreshCalendar(siteId, { carCountDelta: true });
            }
            return json({ jobs }, 200);
        } catch (error) {
            if (error instanceof SmartShiftJobsNotFoundError) {
                return json({ error: error.message }, 404);
            }
            throw error;
        }
    })(req);
}
