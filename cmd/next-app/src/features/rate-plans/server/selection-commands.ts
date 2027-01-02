import { commitSelection } from './selection-transaction';
import { applyHandoff, type HandoffInput } from './apply-handoff';
import { siteLocalDateString } from '@/lib/calendar-day';
import { applyTariffSelectionOnClient, type ApplyTariffSelectionResult, type ApplyTariffSelectionInput } from './apply-selection';
import { loadTimeline } from './load-timeline';
import { commitReviewedSelection as commitReview } from './commit-reviewed-selection';
import type { CommitReviewedSelectionInput } from './selection-candidates';
import type { SiteTariffsTimelineResponse } from '../contracts/tariff-contract';

export async function applySelection(
  siteId: string,
  input: ApplyTariffSelectionInput
): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
  const result = await commitSelection(siteId, input.userId, input.scope, (client, site) => {
    const today = siteLocalDateString(new Date(), site.timezone || 'UTC');
    return applyTariffSelectionOnClient(client, siteId, today, input);
  });
  return {
    ...result,
    timeline: await loadTimeline(siteId, input.userId),
  };
}

export async function commitReviewedSelection(
  siteId: string,
  input: CommitReviewedSelectionInput
): Promise<ApplyTariffSelectionResult & { timeline: SiteTariffsTimelineResponse }> {
  const result = await commitReview(siteId, input);
  const { userId } = input;
  return {
    ...result,
    timeline: await loadTimeline(siteId, userId),
  };
}

export async function commitAiHandoffSelections(
  siteId: string,
  input: HandoffInput
): Promise<import('@/features/rate-plans/contracts/tariff-contract').TariffAiHandoffCommitResponse> {
  const result = await applyHandoff(siteId, input);
  return { ...result, timeline: await loadTimeline(siteId, input.userId) };
}
