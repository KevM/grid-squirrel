import { type NextRequest } from 'next/server';
import { authorizeSiteWrite, json } from '@/app/api/site/[id]/site-write';
import { errorFields, observeRoute } from '@/lib/observability';
import { parseSystemCostsInput } from '@/lib/system-costs';
import { jsonWithETag } from '@/features/rate-plans/server/tariff-etag';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';

export const dynamic = 'force-dynamic';

export function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/system-costs', async () => {
    const access = await authorizeSiteWrite(req, context, 'required');
    if (access.response) return access.response;
    const { siteId, user } = access;
    try {
      const input = parseSystemCostsInput(await req.json().catch(() => null));
      const timeline = await timelineOps.saveSystemCosts(siteId, user.id, input);
      return jsonWithETag(timeline);
    } catch (error) {
      if (error instanceof TariffValidationError) return json({ error: error.message }, 400);
      if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
      return json({ error: 'Could not save system costs.', ...errorFields(error) }, 500);
    }
  })(req);
}
