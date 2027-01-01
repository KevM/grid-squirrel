import { after, type NextRequest } from 'next/server';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import { changeJobList, createOrDuplicateJob } from '@/features/smart-shift/server/job-commands';
import { jobRequest } from './job-request';

export const dynamic = 'force-dynamic';
const route = '/api/site/[id]/jobs';
type Context = { params: Promise<{ id: string }> };

export function GET(req: NextRequest, { params }: Context) {
    return jobRequest(req, params, route, 'GET', async ({ id }) => ({
        jobs: await new SmartShiftJobsRepo().listOrSeed(id),
    }));
}

export function POST(req: NextRequest, { params }: Context) {
    return jobRequest(req, params, route, 'POST', ({ id }, body) => createOrDuplicateJob(id, body, after));
}

export function PATCH(req: NextRequest, { params }: Context) {
    return jobRequest(req, params, route, 'PATCH', ({ id }, body) => changeJobList(id, body));
}
