import { json, utilityError, readRatePlanWrite, utilityAccess } from '../utility-request';
import { NextRequest } from 'next/server';
import { errorFields, observeRoute } from '@/lib/observability';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { UtilityChangedError } from '@/features/rate-plans/server/tariff-timeline-repo';
import { parseHistoryPeriods } from '@/features/rate-plans/domain/urdb/history-periods';
import { HistoryPeriodError } from '@/features/rate-plans/server/urdb/history-expand';
import { HistoryConflict, loadHistoryChoices, saveHistoryChoices } from '@/features/rate-plans/server/urdb/history-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

const route = '/api/site/[id]/utility/history';
type Context = { params: Promise<{ id: string }> };

function historyError(error: unknown, action: 'load' | 'save') {
  const response = utilityError(error, 'plan');
  if (response) return response;
  if (error instanceof UtilityChangedError) return json({ error: 'Utility changed. Start again.' }, 409);
  if (error instanceof HistoryConflict) return json({ error: error.message }, 409);
  if (error instanceof HistoryPeriodError) return json({ error: error.message }, 400);
  return json({ error: `Could not ${action} rate plan history.`, ...errorFields(error) }, 500);
}

export function GET(req: NextRequest, context: Context) {
  return observeRoute(route, async () => {
    const access = await utilityAccess(context, 'history');
    if (access.response) return access.response;
    const { siteId } = access;
    try {
      return json(await loadHistoryChoices(siteId));
    } catch (error) {
      return historyError(error, 'load');
    }
  })(req);
}

export function PUT(req: NextRequest, context: Context) {
  return observeRoute(route, async () => {
    const access = await readRatePlanWrite(req, context);
    if (access.response) return access.response;
    const { siteId, user, body } = access;
    try {
      const periods = parseHistoryPeriods(body);
      if (typeof periods === 'string') return json({ error: periods }, 400);
      return jsonWithETag(await saveHistoryChoices(siteId, user.id, periods));
    } catch (error) {
      return historyError(error, 'save');
    }
  })(req);
}
