import { NextRequest } from 'next/server';
import { IoDeadlineError, withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { PublicPlansIneligibleError, publicPlansIneligiblePayload } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { json, readRatePlanWrite } from '@/app/api/site/[id]/rate-plan-request';
import { previewTariffSelection } from '@/features/rate-plans/server/tariff-selection-service';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError, UtilityChangedError } from '@/features/rate-plans/server/tariff-timeline-repo';
import { UrdbUnavailableError } from '@/lib/urdb/client';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/selection/preview', async () => {
    const request = await readRatePlanWrite(req, context);
    if (request.response) return request.response;
    const { siteId, user, body } = request;
    try {
      const preview = await withIoDeadline(30_000, () =>
        previewTariffSelection(siteId, user.id, body)
      );
      return json(preview, 200);
    } catch (error) {
      if (error instanceof UrdbUnavailableError || error instanceof IoDeadlineError) {
        return json({ error: 'Utility rates are unavailable right now.' }, 503);
      }
      if (error instanceof PublicPlansIneligibleError) {
        return json(publicPlansIneligiblePayload(error), 409);
      }
      if (error instanceof UtilityChangedError) return json({ error: error.message }, 409);
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not preview rate plan change.', ...errorFields(error) }, 500);
    }
  })(req);
}
