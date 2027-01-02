import { authorizeSiteWrite, json } from '../../site-write';
import { type NextRequest } from 'next/server';
import { runOnboardingStepForSite } from '@/features/solar/server/history-onboarding-service';
import { observeRoute } from '@/lib/observability';
import { SiteRepo } from '@/lib/site-repo';
import { loadSolarSystemBody } from '@/features/solar/server/solar-system-body';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return observeRoute('/api/site/[id]/onboarding/step', async () => {
    const access = await authorizeSiteWrite(req, context);
    if (access.response) return access.response;
    const { siteId } = access;

    const site = await new SiteRepo().getSite(siteId);
    if (!site) {
      return json({ error: 'Site not found' }, 404);
    }

    const step = await runOnboardingStepForSite(siteId, { leaseSeconds: 45 });
    if (step.outcome === 'not_found') {
      return json({ error: 'Site not found' }, 404);
    }

    const { presentation } = await loadSolarSystemBody(site, {
      onboarding: step.onboarding,
      solarLayout: step.layout,
      ...(step.outcome === 'rate_limited' ? { userRetryAfter: step.retryAt } : {}),
    });

    const body = { outcome: step.outcome, onboarding: step.onboarding, solarLayout: step.layout, presentation };
    if (step.outcome === 'rate_limited') {
      return json({ ...body, retryAfterSeconds: step.retryAfterSeconds }, 529, {
        'Retry-After': String(step.retryAfterSeconds),
      });
    }
    return json(body);
  })(req);
}
