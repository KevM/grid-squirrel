import { after, NextRequest } from 'next/server';
import { IoDeadlineError, withIoDeadline } from '@/lib/io-deadline';
import { errorFields, flushLogEvents, observeRoute } from '@/lib/observability';
import { PublicPlansIneligibleError, publicPlansIneligiblePayload } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { json, readRatePlanWrite } from '@/app/api/site/[id]/rate-plan-request';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { REATTRIBUTION_AFTER_MAX_TIME_MS, runSiteReattribution } from '@/features/rate-plans/server/tariff-reattribution';
import { commitTariffSelection } from '@/features/rate-plans/server/tariff-selection-service';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import {
  TariffNotFoundError,
  TariffSelectionConflictError,
  UtilityChangedError,
} from '@/features/rate-plans/server/tariff-timeline-repo';
import { UrdbUnavailableError } from '@/lib/urdb/client';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

export const dynamic = 'force-dynamic';
// The background estimate can run for up to 40 seconds after the response.
export const maxDuration = 60;

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/selection', async () => {
    const request = await readRatePlanWrite(req, context);
    if (request.response) return request.response;
    const { siteId, user, body } = request;
    try {
      const committed = await withIoDeadline(30_000, () =>
        commitTariffSelection(siteId, user.id, body)
      );
      if (!committed.unchanged && committed.reattributionRange !== null) {
        after(async () => {
          try {
            await withIoDeadline(10_000, () =>
              runSiteReattribution({ siteId, trigger: 'after', maxTimeMs: REATTRIBUTION_AFTER_MAX_TIME_MS })
            );
          } finally {
            flushLogEvents();
          }
        });
      }
      startPendingEstimates(siteId, committed.timeline);
      return jsonWithETag(committed, 200);
    } catch (error) {
      if (error instanceof TariffSelectionConflictError) {
        return json(
          {
            error: error.message,
            code: error.code,
            refreshPath: error.refreshPath,
            preview: error.preview,
          },
          409
        );
      }
      if (error instanceof PublicPlansIneligibleError) {
        return json(publicPlansIneligiblePayload(error), 409);
      }
      if (error instanceof UtilityChangedError) return json({ error: error.message }, 409);
      if (error instanceof UrdbUnavailableError || error instanceof IoDeadlineError) {
        return json({ error: 'Utility rates are unavailable right now.' }, 503);
      }
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not save rate plan selection.', ...errorFields(error) }, 500);
    }
  })(req);
}
