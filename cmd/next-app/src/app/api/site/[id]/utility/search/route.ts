import { json, utilityError, utilityAccess, eligibleUtilitySite } from '../utility-request';
import { NextRequest } from 'next/server';
import { withIoDeadline } from '@/lib/io-deadline';
import { errorFields, observeRoute } from '@/lib/observability';
import { TariffTimelineRepo } from '@/features/rate-plans/server/tariff-timeline-repo';
import { utilityNames } from '@/lib/urdb/client';
import { searchUtilities } from '@/lib/urdb/utility-lookup';

export const dynamic = 'force-dynamic';

export function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/utility/search', async () => {
    const access = await utilityAccess(context, 'selection');
    if (access.response) return access.response;
    const { siteId } = access;
    const query = req.nextUrl.searchParams.get('q')?.trim() ?? '';
    if (query.length < 2 || query.length > 64) return json({ error: 'Enter 2 to 64 characters.' }, 400);
    try {
      await eligibleUtilitySite(new TariffTimelineRepo(), siteId);
      const names = await withIoDeadline(30_000, () => utilityNames());
      return json({ utilities: searchUtilities(query, names) });
    } catch (error) {
      const response = utilityError(error, 'search');
      if (response) return response;
      return json({ error: 'Could not search utilities.', ...errorFields(error) }, 500);
    }
  })(req);
}
