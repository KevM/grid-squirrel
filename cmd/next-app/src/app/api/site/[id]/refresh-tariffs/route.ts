import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { Importer } from '@/lib/importer';
import { errorFields, observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

export function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return observeRoute('/api/site/[id]/refresh-tariffs', async () => {
    if (isCrossOriginRequest(request)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    try {
      const { id: siteId } = await params;
      setLogContext({ siteId });

      const hasAccess = await verifySiteAccess(siteId);
      if (!hasAccess) {
        return json({ error: 'Unauthorized' }, 403);
      }

      const user = await getCurrentUser();
      const beforeTimeline = await timelineOps.getTimeline(siteId, user?.id ?? null);

      const client = await createTeslaClientForSite(siteId);
      if (!client) {
        return json({ error: 'Site has no Tesla credentials' }, 401);
      }

      const importer = new Importer(client);
      const updatedSite = await importer.ensureSite(siteId);
      if (!updatedSite) {
        return json({ error: 'Couldn’t refresh your rate plan from Tesla.' }, 500);
      }

      const timeline = await timelineOps.getTimeline(siteId, user?.id ?? null);
      const updatedFromTesla =
        timeline.teslaSync.latestTariffId !== null &&
        timeline.teslaSync.latestTariffId !== beforeTimeline.teslaSync.latestTariffId;

      startPendingEstimates(siteId, timeline);
      return jsonWithETag({
        success: true,
        message: 'Rate plan refreshed',
        updatedFromTesla,
        timeline,
      });
    } catch (error) {
      if (error instanceof TariffNotFoundError) {
        return json({ error: 'Site not found' }, 404);
      }
      return json({ error: 'Couldn’t refresh your rate plan from Tesla.', ...errorFields(error) }, 500);
    }
  })(request);
}
