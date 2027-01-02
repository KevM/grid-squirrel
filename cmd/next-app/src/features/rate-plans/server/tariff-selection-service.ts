import { listPublicPlans, preparePublicRateOutsideLock } from './public-selection';
import { buildManualCandidateSnapshot, resolvePublicSelectionPlans } from './selection-candidates';
import { validateTariffSelectionCommit, validateTariffSelectionRequest } from '../domain/selection-request';
import type {
  PublicUtilityPlansResponse,
  TariffSelectionRequest,
  TariffReviewPlanSnapshot,
  TariffSelectionCommitResponse,
  TariffSelectionPreviewResponse,
} from '@/features/rate-plans/contracts/tariff-contract';
import { buildTariffSelectionPreview, type CandidateRevision, type ConversionInputsRecord } from './tariff-selection';
import { siteLocalDateString } from '@/lib/calendar-day';
import { TariffValidationError, validateEffectiveDates } from '@/features/rate-plans/domain/tariff-timeline';
import * as timelineOps from './timeline-operations';
import { TariffNotFoundError } from './timeline-operations';
import { monthlyUsage as defaultMonthlyUsage } from './urdb/monthly-usage';
import { memoisedApi, type UrdbApi } from './urdb/memoised-api';
import { buildResolvedPublicPlan } from './public-rate-conversion';
import { deriveRatePlanEligibility, type RatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';

export interface TariffSelectionServiceDeps {
  now?: () => Date;
  repo?: Pick<
    typeof timelineOps,
    | 'getSiteUtilityContext'
    | 'loadSitePublicConversionContext'
    | 'loadSelectionTimelineSnapshot'
    | 'commitReviewedSelection'
    | 'getTimeline'
  >;
  urdb?: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>;
  monthlyUsage?: (siteId: string, timezone: string, now: Date) => Promise<number | null>;
}

function siteEligibilityFromContext(ctx: {
  eligibility?: RatePlanEligibility;
  rateCountry?: string | null;
}): RatePlanEligibility {
  if (ctx.eligibility !== undefined) {
    return ctx.eligibility;
  }
  return deriveRatePlanEligibility(ctx.rateCountry ?? null);
}

function resolveServiceDeps(deps?: TariffSelectionServiceDeps) {
  const memo = memoisedApi();
  return {
    now: deps?.now ?? (() => new Date()),
    repo: deps?.repo ?? timelineOps,
    urdb: deps?.urdb ?? memo,
    monthlyUsage: deps?.monthlyUsage ?? defaultMonthlyUsage,
  };
}

async function selectionContext(siteId: string, deps?: TariffSelectionServiceDeps, at?: Date) {
  const { now: getNow, repo, urdb, monthlyUsage } = resolveServiceDeps(deps);
  const now = at ?? getNow();

  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');

  const timezone = site.timezone || 'UTC';
  const siteCurrency = (site.currency || 'USD').trim().toUpperCase();
  const today = siteLocalDateString(now, timezone);
  const eligibility = siteEligibilityFromContext(site);
  return { siteId, site, timezone, siteCurrency, today, eligibility, now, repo, urdb, monthlyUsage };
}

export async function listPublicUtilityPlansForSite(
  siteId: string,
  opts: { effectiveDate?: string | null; now?: Date } = {},
  deps?: TariffSelectionServiceDeps
): Promise<PublicUtilityPlansResponse> {
  const context = await selectionContext(siteId, deps, opts.now);
  let effectiveDate = context.today;
  if (opts.effectiveDate != null) {
    effectiveDate = opts.effectiveDate.trim();
    validateEffectiveDates(effectiveDate, null, context.today);
  }
  return listPublicPlans(context, effectiveDate);
}

// Preview and commit each take a fresh snapshot. All provider calls finish before the commit lock.
async function prepareSelection<T extends TariffSelectionRequest>(
  siteId: string,
  raw: unknown,
  validate: (raw: unknown, today: string) => T,
  deps?: TariffSelectionServiceDeps,
) {
  const context = await selectionContext(siteId, deps);
  const request = validate(raw, context.today);
  if (request.scope === 'reference' && request.candidate.kind === 'restore_tesla') {
    throw new TariffValidationError('Tesla restoration is only available for your rate plan.');
  }
  const publicRate = request.candidate.kind === 'public'
    ? await preparePublicRateOutsideLock(context, request, request.candidate.label)
    : undefined;
  return { ...context, request, publicRate };
}

export async function previewTariffSelection(
  siteId: string,
  viewerUserId: string,
  rawRequest: unknown,
  deps?: TariffSelectionServiceDeps
): Promise<TariffSelectionPreviewResponse> {
  const { repo, site, timezone, siteCurrency, today, eligibility, request: validatedRequest, publicRate: preparedPublic } =
    await prepareSelection(siteId, rawRequest, validateTariffSelectionRequest, deps);

  const snapshot = await repo.loadSelectionTimelineSnapshot({
    siteId,
    scope: validatedRequest.scope,
    viewerUserId,
    request: validatedRequest,
    comparisonRevisionStarts: validatedRequest.effectiveTo === null
      ? preparedPublic?.revisions?.map(revision => revision.effectiveFrom)
      : undefined,
  });

  if (validatedRequest.candidate.kind === 'manual' && snapshot.manualNameTaken) {
    throw new TariffValidationError(
      `A rate plan named "${validatedRequest.candidate.name.trim()}" already exists. Choose a different name.`
    );
  }

  let candidatePlan: TariffReviewPlanSnapshot | null = null;
  let conversionInputs: ConversionInputsRecord | undefined;
  let candidateRevisions: CandidateRevision[] | undefined;

  if (validatedRequest.candidate.kind === 'public' && preparedPublic) {
    const plans = resolvePublicSelectionPlans(preparedPublic, buildResolvedPublicPlan, {
      siteCurrency,
      utilityName: preparedPublic.preLockUtilityName,
      effectiveFrom: validatedRequest.effectiveFrom,
      effectiveTo: validatedRequest.effectiveTo,
      todaySiteLocal: today,
      fallbackSellRate: snapshot.fallbackSellRate,
      hasTeslaSellFallback: snapshot.hasTeslaSellFallback,
    }, snapshot.comparisonSellRates);
    candidatePlan = plans.candidate.plan;
    conversionInputs = plans.candidate.conversionInputs;
    candidateRevisions = plans.revisions;
  } else if (validatedRequest.candidate.kind === 'manual') {
    candidatePlan = buildManualCandidateSnapshot(
      validatedRequest.candidate.name,
      validatedRequest.candidate.seasons
    );
  }

  return buildTariffSelectionPreview({
    siteId,
    timezone,
    currency: siteCurrency,
    todaySiteLocal: today,
    holidaysUseWeekendSchedule: true,
    request: validatedRequest,
    existingSpans: snapshot.existingSpans,
    candidatePlan,
    candidateRevisions,
    followedReference: site.followedReference,
    restorationTargets: snapshot.restorationTargets,
    eligibility,
    conversionInputs,
  });
}

export async function commitTariffSelection(
  siteId: string,
  userId: string,
  rawCommit: unknown,
  deps?: TariffSelectionServiceDeps
): Promise<TariffSelectionCommitResponse> {
  const { repo, now, request: commit, publicRate } =
    await prepareSelection(siteId, rawCommit, validateTariffSelectionCommit, deps);

  return repo.commitReviewedSelection(siteId, {
    userId,
    commit,
    publicRate,
    resolvePublicPlan: buildResolvedPublicPlan,
    deriveEligibility: ({ rateCountry }) => deriveRatePlanEligibility(rateCountry),
    now,
  });
}
