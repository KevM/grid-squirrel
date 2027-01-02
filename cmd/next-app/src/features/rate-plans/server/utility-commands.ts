import type { ExpandedRevision } from '@/features/rate-plans/server/urdb/history-expand';
import { type FixedComparisonWrite } from './fixed-comparisons';
import { loadTimeline } from './load-timeline';
import { writeRateCountry } from './write-rate-country';
import { writeSiteUtility, writePlanLabel } from './write-site-utility';
import { writeRateHistory } from './write-rate-history';
import type { SiteTariffsTimelineResponse } from '../contracts/tariff-contract';

export async function setSiteRateCountry(
  siteId: string,
  userId: string,
  rawInput: unknown
): Promise<{
  timeline: SiteTariffsTimelineResponse;
  reattributionRange: { fromDate: string; toDate: string | null } | null;
}> {
  const reattributionRange = await writeRateCountry(siteId, userId, rawInput);
  return { timeline: await loadTimeline(siteId, userId), reattributionRange };
}

export async function setSiteUtility(siteId: string, userId: string, input: { name: string } | { skipped: true }): Promise<SiteTariffsTimelineResponse> {
  await writeSiteUtility(siteId, userId, input);
  return loadTimeline(siteId, userId);
}

export async function setSitePlanLabel(siteId: string, userId: string, label: string, expectedUtility: string): Promise<SiteTariffsTimelineResponse> {
  await writePlanLabel(siteId, userId, label, expectedUtility);
  return loadTimeline(siteId, userId);
}

/**
 * Saves the owner's answers from the rate plan history guide in one transaction: each public
 * rate revision becomes an owner (`manual`) plan, clipped to the fill window minus the owner's
 * own plans, and `openLabel` (only without Tesla versions) becomes the site's plan pick.
 */
export async function saveRatePlanHistory(siteId: string, userId: string, expectedUtility: string, revisions: ExpandedRevision[], openLabel: string | null, fixed: FixedComparisonWrite[] = []): Promise<SiteTariffsTimelineResponse> {
  await writeRateHistory(siteId, userId, expectedUtility, revisions, openLabel, fixed);
  return loadTimeline(siteId, userId);
}
