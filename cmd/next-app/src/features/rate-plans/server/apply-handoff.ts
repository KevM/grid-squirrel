import {
  buildBatchAiHandoffPreviewWithDetails,
  TariffAiHandoffConflictError,
} from './tariff-ai-preview';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { siteLocalDateString } from '@/lib/calendar-day';
import { deriveRatePlanEligibility } from '../domain/rate-plan-eligibility';
import { minDate, maxEnd } from '../domain/period-dates';
import { loadScopeSelectionSpans } from './selection-spans';
import { applyTariffSelectionOnClient, type ApplyTariffSelectionResult } from './apply-selection';
import { commitSelection } from './selection-transaction';

export interface HandoffInput {
  userId: string;
  rawInput: string;
  expectedReviewHash: string;
  verifiedAgainstBill: boolean;
  now?: Date;
}

export async function applyHandoff(siteId: string, input: HandoffInput) {
  const { userId, rawInput, expectedReviewHash, verifiedAgainstBill } = input;
  const now = input.now ?? new Date();
  const result = await commitSelection(siteId, userId, 'mixed', async (client, site) => {
    const selectionIds: number[] = [];
    const tariffIds: number[] = [];
    let appliedActualCount = 0;
    let appliedReferenceCount = 0;
    let reattributionRange: ApplyTariffSelectionResult['reattributionRange'] = null;
    const timezone = site.timezone || 'UTC';
    const currency = (site.currency || 'USD').trim().toUpperCase();
    const today = siteLocalDateString(now, timezone);
    const eligibility = deriveRatePlanEligibility(site.rate_country ?? null);

    const actualSpans = await loadScopeSelectionSpans(client, siteId, 'actual', userId);
    const referenceSpans = await loadScopeSelectionSpans(client, siteId, 'reference', userId);

    const built = buildBatchAiHandoffPreviewWithDetails({
      siteId,
      timezone,
      currency,
      todaySiteLocal: today,
      eligibility,
      rawInput,
      actualSpans,
      referenceSpans,
    });

    if (built.response.reviewHash !== expectedReviewHash) {
      throw new TariffAiHandoffConflictError(built.response);
    }

    const effectiveVerified = verifiedAgainstBill || built.citesUtilityBill;

    for (const item of [...built.changedActual, ...built.changedReference]) {
      const res = await applyTariffSelectionOnClient(client, siteId, today, {
        scope: item.scope,
        effectiveFrom: item.period.effectiveFrom,
        effectiveTo: item.period.effectiveTo,
        userId,
        verifiedAgainstBill: effectiveVerified,
        candidate: {
          kind: 'manual',
          name: item.period.name,
          seasons: item.period.seasons,
          holidaysUseWeekendSchedule: true,
        },
        candidateKindOverride: 'ai_handoff',
        allowMinuteResolution: true,
        reviewHash: item.preview.reviewHash,
      });
      selectionIds.push(...res.selectionIds);
      tariffIds.push(...res.tariffIds);
      if (!res.unchanged) {
        if (item.scope === 'actual') appliedActualCount += 1;
        else appliedReferenceCount += 1;
      }
      if (item.scope === 'actual' && res.reattributionRange) {
        const { fromDate, toDate } = res.reattributionRange;
        reattributionRange = reattributionRange ? {
          fromDate: minDate(reattributionRange.fromDate, fromDate),
          toDate: maxEnd(reattributionRange.toDate, toDate),
        } : { fromDate, toDate };
      }
    }

    return {
      selectionIds, tariffIds: [...new Set(tariffIds)], appliedActualCount, appliedReferenceCount,
      unchanged: appliedActualCount === 0 && appliedReferenceCount === 0, reattributionRange,
    };
  });
  const { appliedActualCount, appliedReferenceCount, unchanged } = result;
  logEvent('info', 'tariff.ai_handoff.committed', {
    appliedActualCount,
    appliedReferenceCount,
    unchanged,
    verifiedAgainstBill,
    accountId: accountFingerprint(userId),
  });
  return result;
}
