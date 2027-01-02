import { json, utilityError, utilityAccess } from '../utility-request';
import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { listPublicUtilityPlansForSite } from '@/features/rate-plans/server/tariff-selection-service';
import { UtilityChangedError } from '@/features/rate-plans/server/tariff-timeline-repo';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/utility/plans', async () => {
    const access = await utilityAccess(context, 'selection');
    if (access.response) return access.response;
    const { siteId } = access;
    try {
      const params = req.nextUrl.searchParams;
      const hasEffectiveDate = params.has('effectiveDate') || params.has('date');
      const effectiveDate = hasEffectiveDate
        ? (params.get('effectiveDate') ?? params.get('date') ?? '')
        : null;
      const response = await withIoDeadline(30_000, () =>
        listPublicUtilityPlansForSite(siteId, { effectiveDate })
      );
      return json(response);
    } catch (error) {
      const response = utilityError(error, 'plan');
      if (response) return response;
      if (error instanceof UtilityChangedError) return json({ error: error.message }, 409);
      return json({ error: 'Could not load utility plans.', ...errorFields(error) }, 500);
    }
  })(req);
}
