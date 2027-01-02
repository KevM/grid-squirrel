import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { scheduleReattribution } from './after-reattribution';
import { errorFields, observeRoute, setLogContext } from '@/lib/observability';
import { isCrossOriginRequest } from '@/lib/request-security';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { TariffValidationError, type TariffPlanWriteInput } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError, TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

function parsePeriodId(raw: string): number | null {
  const id = Number(raw);
  return Number.isInteger(id) && id > 0 ? id : null;
}

type WriteContext =
  | { action: 'save'; params: Promise<{ id: string }> }
  | { action: 'update' | 'delete'; params: Promise<{ id: string; periodId: string }> };

export function writePeriod(req: NextRequest, kind: 'actual' | 'reference', context: WriteContext) {
  const { action } = context;
  const reference = kind === 'reference';
  const path = reference ? '/api/site/[id]/tariffs/reference' : '/api/site/[id]/tariffs';
  return observeRoute(action === 'save' ? path : path + '/[periodId]', async () => {
    if (isCrossOriginRequest(req)) {
      return json({ error: 'Cross-origin requests are not allowed' }, 403);
    }
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId))) {
      return json({ error: 'Unauthorized' }, 401);
    }
    const periodId = action === 'save' ? null : parsePeriodId((await context.params).periodId);
    if (action !== 'save' && periodId === null) {
      return json({ error: 'Invalid rate plan period id' }, 400);
    }
    try {
      const repo = new TariffTimelineRepo();
      let timeline;
      if (periodId === null) {
        const body: TariffPlanWriteInput = await req.json();
        timeline = reference
          ? await repo.createReferencePeriod(siteId, user.id, body)
          : await repo.createManualPeriod(siteId, user.id, body);
      } else if (action === 'update') {
        const body: Partial<TariffPlanWriteInput> = await req.json();
        timeline = reference
          ? await repo.updateReferencePeriod(siteId, user.id, periodId, body)
          : (await repo.updatePeriod(siteId, periodId, user.id, body)).timeline;
      } else {
        timeline = reference
          ? await repo.deleteReferencePeriod(siteId, periodId, user.id)
          : (await repo.deleteManualPeriod(siteId, periodId, user.id)).timeline;
      }
      if (!reference) {
        scheduleReattribution(siteId);
        startPendingEstimates(siteId, timeline);
      }
      return jsonWithETag(timeline, action === 'save' ? 201 : 200);
    } catch (error) {
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      const label = reference ? 'reference rate plan' : 'rate plan';
      return json({ error: `Could not ${action} ${label}.`, ...errorFields(error) }, 500);
    }
  })(req);
}
