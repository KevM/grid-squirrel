import { type NextRequest } from 'next/server';
import { authorizeSiteWrite, json } from '@/app/api/site/[id]/site-write';
import { scheduleReattribution } from './after-reattribution';
import { errorFields, observeRoute } from '@/lib/observability';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError } from '@/features/rate-plans/server/tariff-not-found';
import { createPeriod, updatePeriod, deletePeriod } from '@/features/rate-plans/server/period-commands';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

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
    const access = await authorizeSiteWrite(req, context, 'required');
    if (access.response) return access.response;
    const { siteId, user } = access;
    const periodId = action === 'save' ? null : parsePeriodId((await context.params).periodId);
    if (action !== 'save' && periodId === null) {
      return json({ error: 'Invalid rate plan period id' }, 400);
    }
    try {
      const timeline = periodId === null
        ? await createPeriod(kind, siteId, user.id, await req.json())
        : action === 'update'
          ? await updatePeriod(kind, siteId, user.id, periodId, await req.json())
          : await deletePeriod(kind, siteId, periodId, user.id);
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
