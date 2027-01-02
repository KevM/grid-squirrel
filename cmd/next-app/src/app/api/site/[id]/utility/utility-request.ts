import { getCurrentUser, verifySiteAccess } from '@/lib/auth-checks';
import { IoDeadlineError } from '@/lib/io-deadline';
import { setLogContext } from '@/lib/observability';
import { UrdbUnavailableError } from '@/lib/urdb/client';
import { assertSiteContextUsEligible, PublicPlansIneligibleError, publicPlansIneligiblePayload } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import type * as timelineOps from '@/features/rate-plans/server/timeline-operations';
import { TariffNotFoundError } from '@/features/rate-plans/server/timeline-operations';
import { json } from '../site-write';

export { json, readRatePlanWrite } from '../rate-plan-request';

export async function utilityAccess(context: { params: Promise<{ id: string }> }, mode: 'history' | 'selection') {
  const { id: siteId } = await context.params;
  setLogContext({ siteId });
  const user = await getCurrentUser();
  // Only history is available with read-only site access.
  if (!user || !(mode === 'history' ? await verifySiteAccess(siteId, 'read') : await verifySiteAccess(siteId))) {
    return { response: json({ error: 'Unauthorized' }, 401) };
  }
  return { siteId };
}

export async function eligibleUtilitySite(repo: Pick<typeof timelineOps, 'getSiteUtilityContext'>, siteId: string) {
  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');
  assertSiteContextUsEligible(site);
  return site;
}

export function utilityError(error: unknown, mode: 'search' | 'plan') {
  if (error instanceof UrdbUnavailableError || error instanceof IoDeadlineError) {
    return json({ error: 'Utility rates are unavailable right now.' }, 503);
  }
  if (error instanceof PublicPlansIneligibleError) return json(publicPlansIneligiblePayload(error), 409);
  if (mode === 'plan' && error instanceof TariffValidationError) return json({ error: error.message }, 400);
  if (error instanceof TariffNotFoundError) return json({ error: error.message }, 404);
}
