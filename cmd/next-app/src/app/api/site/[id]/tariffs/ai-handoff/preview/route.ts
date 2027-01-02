import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { json, readRatePlanWrite } from '@/app/api/site/[id]/rate-plan-request';
import { previewAiRatePlanHandoff } from '@/features/rate-plans/server/tariff-ai-handoff-service';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { TariffNotFoundError } from '@/features/rate-plans/server/tariff-timeline-repo';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/tariffs/ai-handoff/preview', async () => {
    const request = await readRatePlanWrite(req, context);
    if (request.response) return request.response;
    const { siteId, user, body } = request;
    try {
      const preview = await withIoDeadline(30_000, () =>
        previewAiRatePlanHandoff(siteId, user.id, body)
      );
      return json(preview, 200);
    } catch (error) {
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not preview AI rate plan changes.', ...errorFields(error) }, 500);
    }
  })(req);
}
