import { after, type NextRequest } from 'next/server';
import { deleteJob, updateJob } from '@/features/smart-shift/server/job-commands';
import { buildSmartShiftPresentation } from '@/features/smart-shift/presentation/build-presentation';
import { evaluateSmartShiftForSite } from '@/features/smart-shift/server/evaluate';
import { jobRequest } from '../job-request';

export const dynamic = 'force-dynamic';
const route = '/api/site/[id]/jobs/[jobId]';
type Context = { params: Promise<{ id: string; jobId: string }> };

export function PATCH(req: NextRequest, { params }: Context) {
    return jobRequest(req, params, route, 'PATCH', async ({ id, jobId }, body) => {
        const result = await updateJob(id, jobId, body);
        if (req.nextUrl.searchParams.get('includeSmartShift') !== '1') return result;
        const model = await evaluateSmartShiftForSite(id, { jobPick: jobId, scheduleBackground: after });
        const presentation = model ? buildSmartShiftPresentation(model, { jobId }) : null;
        return { ...result, model, presentation };
    });
}

export function DELETE(req: NextRequest, { params }: Context) {
    return jobRequest(req, params, route, 'DELETE', ({ id, jobId }) => deleteJob(id, jobId));
}
