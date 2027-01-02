import { authorizeSiteWrite, json } from '../../site-write';
import { type NextRequest } from 'next/server';
import { formatSiteDate } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import { observeRoute } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { loadSolarSystemBody } from '@/features/solar/server/solar-system-body';

export const dynamic = 'force-dynamic';

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/onboarding/restart', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const siteToday = formatSiteDate(new Date(), site.timezone);
    const onboarding = new HistoryOnboardingRepo().restart(siteId, siteToday);
    return json(await loadSolarSystemBody(site, { onboarding }));
  })(req);
}
