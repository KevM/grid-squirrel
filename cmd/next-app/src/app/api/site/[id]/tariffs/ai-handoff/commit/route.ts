import { after, NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, flushLogEvents, observeRoute } from '@/lib/observability';
import { json, readRatePlanWrite } from '@/app/api/site/[id]/rate-plan-request';
import {
  commitAiRatePlanHandoff,
  TariffAiHandoffConflictError,
} from '@/features/rate-plans/server/tariff-ai-handoff-service';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { REATTRIBUTION_AFTER_MAX_TIME_MS, runSiteReattribution } from '@/features/rate-plans/server/tariff-reattribution';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError } from '@/features/rate-plans/server/tariff-timeline-repo';
import { startPendingEstimates } from '@/features/rate-plans/server/urdb/start-estimates';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/ai-handoff/commit', async () => {
    const request = await readRatePlanWrite(req, context);
    if (request.response) return request.response;
    const { siteId, user, body } = request;
    try {
      const committed = await withIoDeadline(30_000, () =>
        commitAiRatePlanHandoff(siteId, user.id, body)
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
      if (error instanceof TariffAiHandoffConflictError) {
        return json(
          {
            error: error.message,
            code: error.code,
            preview: error.preview,
          },
          409
        );
      }
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not apply AI rate plan changes.', ...errorFields(error) }, 500);
    }
  })(req);
}
