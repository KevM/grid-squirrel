import { loadSiteSellFallbackOnClient } from './tesla-rate-fallback';
import { commitSelection } from './selection-transaction';
import { accountFingerprint, logEvent } from '@/lib/observability';
import { isFixedRate } from '@/features/rate-plans/domain/urdb/convert';
import { buildTariffSelectionPreview, followsUtilityPlan, supersedesFollowedLabel, type ConversionInputsRecord } from './tariff-selection';
import type { TariffReviewPlanSnapshot, TariffSelectionPreviewResponse } from '@/features/rate-plans/contracts/tariff-contract';
import { assertUsRatePlanEligibility, deriveRatePlanEligibility, UtilityChangedError } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { siteLocalDateString } from '@/lib/calendar-day';
import { TariffValidationError, validateEffectiveDates } from '@/features/rate-plans/domain/tariff-timeline';
import { applyEstimatesOnClient } from './tariff-estimate-store';
import { bumpSiteTimelineRevisionOnClient, stampSelectionTimelineRevisionOnClient } from './tariff-selection-store';
import { applyTariffSelectionOnClient, type ApplyTariffSelectionCandidate, type ApplyTariffSelectionResult, type ApplyTariffSelectionInput } from './apply-selection';
import { findIdempotentRetryOnClient } from './selection-retry';
import { setFollowedReferenceLabelOnClient, clearSupersededFollowOnClient } from './fixed-comparisons';

import { buildManualCandidateSnapshot, resolvePublicSelectionPlans, type CommitReviewedSelectionInput, type ResolvedPublicRevision } from './selection-candidates';
import { loadComparisonSellRatesOnClient, loadReviewSpans } from './selection-snapshot';

export class TariffSelectionConflictError extends Error {
  readonly status = 409;
  readonly code = 'REVIEW_STALE' as const;
  readonly refreshPath: string;
  readonly preview: TariffSelectionPreviewResponse;

  constructor(
    siteId: string,
    preview: TariffSelectionPreviewResponse,
    message = 'This rate plan preview is out of date because the timeline or utility rates changed. Review the updated details before saving.'
  ) {
    super(message);
    this.refreshPath = `/api/site/${encodeURIComponent(siteId)}/tariffs/selection/preview`;
    this.preview = preview;
  }
}

export async function commitReviewedSelection(siteId: string, input: CommitReviewedSelectionInput) {
  const { userId, commit, publicRate, resolvePublicPlan, deriveEligibility } = input;
  const now = input.now ?? new Date();
  const result = await commitSelection(siteId, userId, commit.scope, async (client, site) => {
    let result: ApplyTariffSelectionResult;
    const timezone = site.timezone || 'UTC';
    const currency = site.currency || 'USD';
    const today = siteLocalDateString(now, timezone);
    validateEffectiveDates(commit.effectiveFrom, commit.effectiveTo, today);
    if (commit.scope === 'reference' && commit.candidate.kind === 'restore_tesla') {
      throw new TariffValidationError('Tesla restoration is only available for your rate plan.');
    }

    const eligibility = deriveEligibility
      ? deriveEligibility({ rateCountry: site.rate_country ?? null })
      : deriveRatePlanEligibility(site.rate_country ?? null);
    if (commit.candidate.kind === 'public') {
      assertUsRatePlanEligibility(eligibility);
    }

    const utilityRes = await client.query<{
      urdb_utility: string | null;
      choice: 'auto' | 'owner' | 'skipped' | null;
      urdb_reference_label: string | null;
      urdb_reference_from: string | null;
    }>(
      'SELECT urdb_utility, choice, urdb_reference_label, urdb_reference_from::text AS urdb_reference_from FROM "SiteUtility" WHERE site_id = $1',
      [siteId]
    );
    const utilityRow = utilityRes.rows[0];
    const utilityName = utilityRow?.urdb_utility ?? null;
    const utilityChoice = utilityRow?.choice ?? null;

    const { existingSpans, restorationTargets } = await loadReviewSpans(client, siteId, commit.scope, userId, commit);

    let candidatePlan: TariffReviewPlanSnapshot | null = null;
    let applyCandidate: ApplyTariffSelectionCandidate;
    let conversionInputs: ConversionInputsRecord | undefined;
    let revisions: ResolvedPublicRevision[] | undefined;

    if (commit.candidate.kind === 'public') {
      if (!utilityName || utilityChoice === 'skipped') {
        throw new UtilityChangedError('Choose a utility first.');
      }
      if (!publicRate || utilityName !== publicRate.preLockUtilityName) {
        throw new UtilityChangedError('Utility changed. Choose a rate plan again.');
      }
      if (currency.trim().toUpperCase() !== 'USD') {
        throw new TariffValidationError(
          `Public utility rate plans are billed in USD and cannot be applied to a site in ${currency.trim().toUpperCase()}.`
        );
      }
      const comparisonSellRates = commit.effectiveTo === null && publicRate.revisions
        ? await loadComparisonSellRatesOnClient(client, siteId, publicRate.revisions.map(revision => revision.effectiveFrom))
        : undefined;
      const fallback = comparisonSellRates
        ? { fallbackSellRate: 0, hasTeslaSellFallback: false }
        : await loadSiteSellFallbackOnClient(client, siteId, commit.effectiveFrom);
      const plans = resolvePublicSelectionPlans(publicRate, resolvePublicPlan, {
        siteCurrency: currency,
        utilityName,
        effectiveFrom: commit.effectiveFrom,
        effectiveTo: commit.effectiveTo,
        todaySiteLocal: today,
        fallbackSellRate: fallback.fallbackSellRate,
        hasTeslaSellFallback: fallback.hasTeslaSellFallback,
      }, comparisonSellRates);
      candidatePlan = plans.candidate.plan;
      applyCandidate = plans.candidate.applyCandidate;
      conversionInputs = plans.candidate.conversionInputs;
      revisions = plans.revisions;
    } else if (commit.candidate.kind === 'manual') {
      candidatePlan = buildManualCandidateSnapshot(commit.candidate.name, commit.candidate.seasons);
      applyCandidate = {
        kind: 'manual',
        name: commit.candidate.name,
        seasons: commit.candidate.seasons,
        holidaysUseWeekendSchedule: true,
      };
    } else {
      applyCandidate = {
        kind: 'restore_tesla',
        originalSelectionId: commit.candidate.originalSelectionId,
      };
    }

    const currentPreview = buildTariffSelectionPreview({
      siteId,
      timezone,
      currency,
      todaySiteLocal: today,
      holidaysUseWeekendSchedule: true,
      request: {
        scope: commit.scope,
        candidate: commit.candidate,
        effectiveFrom: commit.effectiveFrom,
        effectiveTo: commit.effectiveTo,
      },
      existingSpans,
      candidatePlan,
      candidateRevisions: revisions,
      followedReference: { label: utilityRow?.urdb_reference_label ?? null, from: utilityRow?.urdb_reference_from ?? null },
      restorationTargets,
      eligibility,
      conversionInputs,
    });

    const follow = followsUtilityPlan(commit) && publicRate && isFixedRate(publicRate.rate);
    if (follow && commit.verifiedAgainstBill) {
      throw new TariffValidationError('Bill verification is unavailable when following a utility plan.');
    }
    if (currentPreview.reviewHash !== commit.expectedReviewHash) {
      // A retry is only the same follow when no owner reference row still overlaps it; reselecting would have cleared those.
      const alreadyFollowing = follow && commit.candidate.kind === 'public'
        && utilityRow?.urdb_reference_label === commit.candidate.label && utilityRow.urdb_reference_from === commit.effectiveFrom
        && !(await client.query(
          `SELECT 1 FROM "TariffReferencePeriod" p
           WHERE p.site_id = $1 AND (p.effective_to IS NULL OR p.effective_to >= $2::date)
             AND (p.source <> 'estimated' OR EXISTS (SELECT 1 FROM "TariffSelection" s WHERE s.id = p.selection_id AND s.choice_kind = 'owner'))
           LIMIT 1`,
          [siteId, commit.effectiveFrom]
        )).rowCount;
      const retryResult = alreadyFollowing
        ? { selectionIds: [], tariffIds: [], createdNewTariffVersion: false, unchanged: true, reattributionRange: null }
        : follow ? null : await findIdempotentRetryOnClient(
          client,
          siteId,
          userId,
          commit,
          candidatePlan,
          existingSpans,
          restorationTargets,
          revisions
        );
      if (!retryResult) {
        throw new TariffSelectionConflictError(siteId, currentPreview);
      }
      result = retryResult;
    } else if (follow && commit.candidate.kind === 'public') {
      await setFollowedReferenceLabelOnClient(client, siteId, userId, commit.candidate.label, commit.effectiveFrom, {
        expectedUtility: utilityName ?? undefined,
        revisions: revisions?.map(revision => ({
          from: revision.effectiveFrom,
          to: revision.effectiveTo,
          label: revision.applyCandidate.urdbLabel,
          revisionStart: revision.applyCandidate.revisionStart,
          name: revision.applyCandidate.name,
          seasons: revision.applyCandidate.seasons,
        })),
      });
      result = { selectionIds: [], tariffIds: [], createdNewTariffVersion: false, unchanged: false, reattributionRange: null };
    } else if (revisions && revisions.length > 1) {
      const applied: ApplyTariffSelectionResult[] = [];
      const referenceBatch: NonNullable<ApplyTariffSelectionInput['referenceBatch']> = { selectionIds: [], layoutChanged: false };
      for (const revision of revisions) {
        applied.push(await applyTariffSelectionOnClient(client, siteId, today, {
          scope: commit.scope,
          effectiveFrom: revision.effectiveFrom,
          effectiveTo: revision.effectiveTo,
          userId,
          verifiedAgainstBill: commit.verifiedAgainstBill,
          candidate: revision.applyCandidate,
          reviewHash: commit.expectedReviewHash,
          referenceBatch,
        }));
      }
      const unchanged = applied.every(item => item.unchanged);
      if (referenceBatch.layoutChanged) await applyEstimatesOnClient(client, siteId, today, 'reference');
      if (!unchanged) await stampSelectionTimelineRevisionOnClient(client, siteId, referenceBatch.selectionIds);
      result = {
        selectionIds: applied.flatMap(item => item.selectionIds),
        tariffIds: [...new Set(applied.flatMap(item => item.tariffIds))],
        createdNewTariffVersion: applied.some(item => item.createdNewTariffVersion),
        unchanged,
        reattributionRange: null,
      };
    } else {
      const clearedFollow = commit.scope === 'reference'
        && supersedesFollowedLabel(commit.effectiveFrom, commit.effectiveTo, utilityRow?.urdb_reference_from ?? null)
        && await clearSupersededFollowOnClient(client, siteId, commit.effectiveFrom);
      result = await applyTariffSelectionOnClient(client, siteId, today, {
        scope: commit.scope,
        effectiveFrom: commit.effectiveFrom,
        effectiveTo: commit.effectiveTo,
        userId,
        verifiedAgainstBill: commit.verifiedAgainstBill,
        candidate: applyCandidate,
        reviewHash: commit.expectedReviewHash,
      });
      if (clearedFollow && result.unchanged) {
        await applyEstimatesOnClient(client, siteId, today, 'reference');
        await bumpSiteTimelineRevisionOnClient(client, siteId);
        result.unchanged = false;
      }
    }
    return result;
  });
  logEvent('info', 'tariff.selection.committed', {
    scope: commit.scope,
    candidateKind: commit.candidate.kind,
    effectiveFrom: commit.effectiveFrom,
    effectiveTo: commit.effectiveTo,
    unchanged: result.unchanged,
    verifiedAgainstBill: commit.verifiedAgainstBill,
    accountId: accountFingerprint(userId),
  });
  return result;
}
