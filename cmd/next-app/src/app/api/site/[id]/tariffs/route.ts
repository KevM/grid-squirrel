import { writePeriod } from './period-write';
import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { errorFields, observeRoute, setLogContext } from '@/lib/observability';
import { conditionalTimelineResponse } from '@/features/rate-plans/server/tariff-etag';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs', async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId, 'read'))) {
      return json({ error: 'Unauthorized' }, 401);
    }
    try {
      const timeline = await timelineOps.getTimeline(siteId, user.id);
      return conditionalTimelineResponse(req, timeline);
    } catch (error) {
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not load rate plans.', ...errorFields(error) }, 500);
    }
  })(req);
}

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return writePeriod(req, 'actual', { action: 'save', params: context.params });
}
