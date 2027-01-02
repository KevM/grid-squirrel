import { json, utilityError, readRatePlanWrite, eligibleUtilitySite } from './utility-request';
import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';
import { utilityNames } from '@/lib/urdb/client';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/utility', async () => {
    const access = await readRatePlanWrite(req, context);
    if (access.response) return access.response;
    const { siteId, user, body } = access;
    try {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request body.' }, 400);
      const input = body as Record<string, unknown>;
      const repo = new TariffTimelineRepo();
      let choice: { name: string } | { skipped: true };
      if (Object.keys(input).length === 1 && input.skipped === true) choice = { skipped: true };
      else if (Object.keys(input).length === 1 && typeof input.name === 'string' && input.name.length > 0) {
        await eligibleUtilitySite(repo, siteId);
        const names = await withIoDeadline(30_000, () => utilityNames());
        if (!names.includes(input.name)) return json({ error: 'Choose a valid utility.' }, 400);
        choice = { name: input.name };
      } else return json({ error: 'Invalid request body.' }, 400);
      const timeline = await repo.setSiteUtility(siteId, user.id, choice);
      startPendingEstimates(siteId, timeline);
      return jsonWithETag(timeline);
    } catch (error) {
      const response = utilityError(error, 'plan');
      if (response) return response;
      return json({ error: 'Could not save utility.', ...errorFields(error) }, 500);
    }
  })(req);
}
