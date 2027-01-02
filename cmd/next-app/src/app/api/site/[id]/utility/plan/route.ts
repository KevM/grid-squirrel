import { json, utilityError, readRatePlanWrite, eligibleUtilitySite } from '../utility-request';
import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { siteLocalDateString } from '@/lib/calendar-day';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { UtilityChangedError } from '@/features/rate-plans/server/timeline-operations';
import { ratesEffectiveOn } from '@/lib/urdb/client';
import { urdbRateToSeasons } from '@/features/rate-plans/domain/urdb/convert';
import { urdbStartDate } from '@/features/rate-plans/domain/urdb/match';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/utility/plan', async () => {
    const access = await readRatePlanWrite(req, context);
    if (access.response) return access.response;
    const { siteId, user, body } = access;
    try {
      if (!body || typeof body !== 'object' || Array.isArray(body)) return json({ error: 'Invalid request body.' }, 400);
      const input = body as Record<string, unknown>;
      if (Object.keys(input).length !== 1 || typeof input.label !== 'string' || !input.label) {
        return json({ error: 'Choose a valid plan.' }, 400);
      }
      const repo = timelineOps;
      const site = await eligibleUtilitySite(repo, siteId);
      const utility = site.name;
      if (!utility) return json({ error: 'Choose a utility first.' }, 409);
      const today = siteLocalDateString(new Date(), site.timezone);
      const rates = await withIoDeadline(30_000, () => ratesEffectiveOn(utility, today, site.timezone));
      const plans = rates.filter(rate => urdbStartDate(rate) !== null &&
        urdbRateToSeasons(rate, { medianMonthlyKwh: null, fallbackSellRate: 0 }).ok);
      if (!plans.some(rate => rate.label === input.label)) return json({ error: 'Choose a valid plan.' }, 400);
      const timeline = await repo.setSitePlanLabel(siteId, user.id, input.label, utility);
      startPendingEstimates(siteId, timeline);
      return jsonWithETag(timeline);
    } catch (error) {
      const response = utilityError(error, 'plan');
      if (response) return response;
      if (error instanceof UtilityChangedError) return json({ error: 'Utility changed. Choose a plan again.' }, 409);
      return json({ error: 'Could not load utility plans.', ...errorFields(error) }, 500);
    }
  })(req);
}
