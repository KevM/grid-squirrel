import { NextRequest, NextResponse } from 'next/server';
import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { IoDeadlineError } from '@/lib/io-deadline';
import { errorFields, observeRoute, setLogContext } from '@/lib/observability';
import {
  PublicPlansIneligibleError,
  publicPlansIneligiblePayload,
} from '@/features/rate-plans/domain/rate-plan-eligibility';
import { isCrossOriginRequest } from '@/lib/request-security';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError, UtilityChangedError } from '@/features/rate-plans/server/tariff-timeline-repo';
import { UrdbUnavailableError } from '@/lib/urdb/client';
import { parseHistoryPeriods } from '@/features/rate-plans/domain/urdb/history-periods';
import { HistoryPeriodError } from '@/features/rate-plans/server/urdb/history-expand';
import { HistoryConflict, loadHistoryChoices, saveHistoryChoices } from '@/features/rate-plans/server/urdb/history-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store, max-age=0' } });

const route = '/api/site/[id]/utility/history';
type Context = { params: Promise<{ id: string }> };

function historyError(error: unknown, action: 'load' | 'save') {
  if (error instanceof UrdbUnavailableError || error instanceof IoDeadlineError) return json({ error: 'Utility rates are unavailable right now.' }, 503);
  if (error instanceof PublicPlansIneligibleError) return json(publicPlansIneligiblePayload(error), 409);
  if (error instanceof UtilityChangedError) return json({ error: 'Utility changed. Start again.' }, 409);
  if (error instanceof HistoryConflict) return json({ error: error.message }, 409);
  if (error instanceof HistoryPeriodError || error instanceof TariffValidationError) return json({ error: error.message }, 400);
  if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
  return json({ error: `Could not ${action} rate plan history.`, ...errorFields(error) }, 500);
}

export function GET(req: NextRequest, context: Context) {
  return observeRoute(route, async () => {
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId, 'read'))) return json({ error: 'Unauthorized' }, 401);
    try {
      return json(await loadHistoryChoices(siteId));
    } catch (error) {
      return historyError(error, 'load');
    }
  })(req);
}

export function PUT(req: NextRequest, context: Context) {
  return observeRoute(route, async () => {
    if (isCrossOriginRequest(req)) return json({ error: 'Cross-origin requests are not allowed' }, 403);
    const { id: siteId } = await context.params;
    setLogContext({ siteId });
    const user = await getCurrentUser();
    if (!user || !(await verifySiteAccess(siteId))) return json({ error: 'Unauthorized' }, 401);
    try {
      let body: unknown;
      try { body = await req.json(); } catch { return json({ error: 'Invalid request body.' }, 400); }
      const periods = parseHistoryPeriods(body);
      if (typeof periods === 'string') return json({ error: periods }, 400);
      return jsonWithETag(await saveHistoryChoices(siteId, user.id, periods));
    } catch (error) {
      return historyError(error, 'save');
    }
  })(req);
}
