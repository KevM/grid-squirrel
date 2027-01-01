import { validateTariffSelectionCommit, validateTariffSelectionRequest } from '../domain/selection-request';
import type {
  PublicUtilityPlanDTO,
  PublicUtilityPlansResponse,
  TariffReviewPlanSnapshot,
  TariffSeasonInput,
  TariffSelectionCommitResponse,
  TariffSelectionPreviewResponse,
  TariffSelectionScope,
} from '@/features/rate-plans/contracts/tariff-contract';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import {
  buildTariffSelectionPreview,
  type CandidateRevision,
  type ConversionInputsRecord,
} from './tariff-selection';
import { siteLocalDateString } from '@/lib/calendar-day';
import { compileSeasonsToParsedTariff, TariffValidationError, validateEffectiveDates } from '@/features/rate-plans/domain/tariff-timeline';
import {
  type PreparedPublicSelection,
  resolvePublicSelectionPlans,
  TariffNotFoundError,
  TariffTimelineRepo,
  UtilityChangedError,
} from './tariff-timeline-repo';
import { isFixedRate } from '@/features/rate-plans/domain/urdb/convert';
import { followedFixedRevisions, ownerPlanMatchesUtility, referenceDesiredSpans } from './urdb/revisions';
import { monthlyUsage as defaultMonthlyUsage } from './urdb/monthly-usage';
import { memoisedApi, type UrdbApi } from './urdb/memoised-api';
import {
  assertSiteCurrencySupportsPublicPlans,
  assertUrdbRateCurrencyCompatible,
  buildResolvedPublicPlan,
  convertUrdbRateWithProvenance,
} from './public-rate-conversion';
import { expandHistoryPeriod, HistoryPeriodError } from '@/features/rate-plans/server/urdb/history-expand';
import { urdbStartDate } from '@/features/rate-plans/domain/urdb/match';
import {
  assertUsRatePlanEligibility,
  deriveRatePlanEligibility,
  type RatePlanEligibility,
} from '@/features/rate-plans/domain/rate-plan-eligibility';
import type { UrdbRate } from '@/lib/urdb/types';
import { normalizeUtilityName } from '@/lib/urdb/utility-lookup';

export interface TariffSelectionServiceDeps {
  now?: () => Date;
  repo?: Pick<
    TariffTimelineRepo,
    | 'getSiteUtilityContext'
    | 'loadSitePublicConversionContext'
    | 'loadSelectionTimelineSnapshot'
    | 'commitReviewedSelection'
    | 'getTimeline'
  >;
  urdb?: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>;
  monthlyUsage?: (siteId: string, timezone: string, now: Date) => Promise<number | null>;
}

function round3(value: number): number {
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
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

function buildManualCandidateSnapshot(name: string, seasons: TariffSeasonInput[]): TariffReviewPlanSnapshot {
  const parsed = compileSeasonsToParsedTariff(name, seasons);
  return {
    tariffId: null,
    version: null,
    periodId: null,
    selectionId: null,
    name,
    utilityName: null,
    source: 'manual',
    choiceKind: 'owner',
    urdbLabel: null,
    revisionStart: null,
    contentHash: tariffContentHash(parsed),
    exportRateProvenance: 'manual',
    holidaysUseWeekendSchedule: true,
    seasons,
    approximationNotes: [],
    verification: null,
  };
}

async function resolvePublicRateForSite(
  urdb: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>,
  utilityName: string,
  label: string,
  effectiveFrom: string,
  timezone: string,
  siteCurrency: string
): Promise<UrdbRate> {
  const selected = await urdb.rateByLabel(label);
  if (!selected) {
    throw new TariffValidationError('That public rate plan could not be found.');
  }
  assertUrdbRateCurrencyCompatible(selected, siteCurrency);

  const directMatch = normalizeUtilityName(selected.utility) === normalizeUtilityName(utilityName);
  if (!directMatch) {
    const inEffect = await urdb.ratesEffectiveOn(utilityName, effectiveFrom, timezone);
    if (!ownerPlanMatchesUtility(selected, utilityName, inEffect)) {
      throw new TariffValidationError('That rate plan is not listed for your utility.');
    }
  }

  return selected;
}

function resolveServiceDeps(deps?: TariffSelectionServiceDeps) {
  const memo = memoisedApi();
  return {
    now: deps?.now ?? (() => new Date()),
    repo: deps?.repo ?? new TariffTimelineRepo(),
    urdb: deps?.urdb ?? memo,
    monthlyUsage: deps?.monthlyUsage ?? defaultMonthlyUsage,
  };
}

export async function listPublicUtilityPlansForSite(
  siteId: string,
  opts: { effectiveDate?: string | null; now?: Date } = {},
  deps?: TariffSelectionServiceDeps
): Promise<PublicUtilityPlansResponse> {
  const { now: getNow, repo, urdb, monthlyUsage } = resolveServiceDeps(deps);
  const now = opts.now ?? getNow();

  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');

  const timezone = site.timezone || 'UTC';
  const siteCurrency = (site.currency || 'USD').trim().toUpperCase();
  const today = siteLocalDateString(now, timezone);

  let effectiveDate = today;
  if (opts.effectiveDate !== undefined && opts.effectiveDate !== null) {
    effectiveDate = opts.effectiveDate.trim();
    validateEffectiveDates(effectiveDate, null, today);
  }

  assertUsRatePlanEligibility(siteEligibilityFromContext(site));

  const utility = site.name;
  if (!utility || site.choice === 'skipped') {
    throw new UtilityChangedError('Choose a utility first.');
  }
  assertSiteCurrencySupportsPublicPlans(siteCurrency);

  const loadFallback = typeof repo.loadSitePublicConversionContext === 'function'
    ? repo.loadSitePublicConversionContext(siteId, effectiveDate)
    : Promise.resolve({ fallbackSellRate: 0, hasTeslaSellFallback: false });

  const [rates, rawMonthly, fallback] = await Promise.all([
    urdb.ratesEffectiveOn(utility, effectiveDate, timezone),
    monthlyUsage(siteId, timezone, now),
    loadFallback,
  ]);
  const medianMonthlyKwh = rawMonthly === null ? null : round3(rawMonthly);

  const plans: PublicUtilityPlanDTO[] = [];
  for (const rate of rates) {
    const converted = convertUrdbRateWithProvenance(rate, {
      siteCurrency,
      effectiveFrom: effectiveDate,
      effectiveTo: null,
      todaySiteLocal: today,
      medianMonthlyKwh,
      fallbackSellRate: fallback.fallbackSellRate,
      hasTeslaSellFallback: fallback.hasTeslaSellFallback,
    });
    if (!converted.ok) continue;
    plans.push({
      label: rate.label,
      name: converted.name,
      utilityName: utility,
      startDate: converted.revisionStart,
      revisionStart: converted.revisionStart,
      kind: converted.kind,
      isDefault: converted.isDefault,
      currency: siteCurrency,
      unit: 'kWh',
      holidaysUseWeekendSchedule: true,
      exportRateProvenance: converted.exportRateProvenance,
      seasons: converted.seasons,
      approximationNotes: converted.approximationNotes,
    });
  }

  plans.sort((a, b) => a.name.localeCompare(b.name) || a.label.localeCompare(b.label));

  return {
    utilityName: utility,
    effectiveDate,
    currency: siteCurrency,
    unit: 'kWh',
    plans,
  };
}

async function preparePublicRateOutsideLock(params: {
  siteId: string;
  scope: TariffSelectionScope;
  eligibility: RatePlanEligibility;
  utilityName: string | null;
  utilityChoice: 'auto' | 'owner' | 'skipped' | null;
  siteCurrency: string;
  timezone: string;
  todaySiteLocal: string;
  label: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  now: Date;
  urdb: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>;
  monthlyUsage: (siteId: string, timezone: string, now: Date) => Promise<number | null>;
}): Promise<PreparedPublicSelection> {
  assertUsRatePlanEligibility(params.eligibility);
  if (!params.utilityName || params.utilityChoice === 'skipped') {
    throw new UtilityChangedError('Choose a utility first.');
  }
  assertSiteCurrencySupportsPublicPlans(params.siteCurrency);

  const [rate, rawMonthly] = await Promise.all([
    resolvePublicRateForSite(
      params.urdb,
      params.utilityName,
      params.label,
      params.effectiveFrom,
      params.timezone,
      params.siteCurrency
    ),
    params.monthlyUsage(params.siteId, params.timezone, params.now),
  ]);
  const medianMonthlyKwh = rawMonthly === null ? null : round3(rawMonthly);

  // Reject unconvertible/unsupported public rates before acquiring any DB lock or loading spans.
  const check = convertUrdbRateWithProvenance(rate, {
    siteCurrency: params.siteCurrency,
    effectiveFrom: params.effectiveFrom,
    effectiveTo: params.effectiveTo,
    todaySiteLocal: params.todaySiteLocal,
    medianMonthlyKwh,
    fallbackSellRate: 0,
    hasTeslaSellFallback: false,
  });
  if (!check.ok) {
    throw new TariffValidationError(check.reason);
  }

  let revisions: PreparedPublicSelection['revisions'];
  if (params.scope === 'reference' && params.effectiveTo !== null) {
    try {
      const expanded = await expandHistoryPeriod(
        { label: params.label, from: params.effectiveFrom, to: params.effectiveTo },
        {
          api: params.urdb,
          utilityName: params.utilityName,
          timeZone: params.timezone,
          today: params.todaySiteLocal,
          convert: { medianMonthlyKwh, fallbackSellRate: 0 },
        }
      );
      if (!expanded.length) throw new TariffValidationError('That public rate plan has no prices for this range.');
      revisions = expanded.map(({ from, to, label, revisionStart, pricingRate }) => ({
        effectiveFrom: from,
        effectiveTo: to,
        rate: pricingRate,
        label,
        revisionStart,
      }));
    } catch (error) {
      if (error instanceof HistoryPeriodError) throw new TariffValidationError(error.message);
      throw error;
    }
  } else if (params.scope === 'reference' && isFixedRate(rate)) {
    const inEffect = await params.urdb.ratesEffectiveOn(params.utilityName, params.todaySiteLocal, params.timezone);
    const followed = await followedFixedRevisions(rate, inEffect, params.urdb.rateByLabel, params.timezone);
    revisions = referenceDesiredSpans([], followed, params.effectiveFrom).map(span => ({
      ...span,
      label: span.rate.label,
      revisionStart: urdbStartDate(span.rate) ?? span.effectiveFrom,
    }));
  }

  return {
    rate,
    preLockUtilityName: params.utilityName,
    medianMonthlyKwh,
    revisions,
  };
}

export async function previewTariffSelection(
  siteId: string,
  viewerUserId: string,
  rawRequest: unknown,
  deps?: TariffSelectionServiceDeps
): Promise<TariffSelectionPreviewResponse> {
  const { now: getNow, repo, urdb, monthlyUsage } = resolveServiceDeps(deps);
  const now = getNow();

  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');

  const timezone = site.timezone || 'UTC';
  const siteCurrency = (site.currency || 'USD').trim().toUpperCase();
  const today = siteLocalDateString(now, timezone);
  const eligibility = siteEligibilityFromContext(site);

  const validatedRequest = validateTariffSelectionRequest(rawRequest, today);
  if (validatedRequest.scope === 'reference' && validatedRequest.candidate.kind === 'restore_tesla') {
    throw new TariffValidationError('Tesla restoration is only available for your rate plan.');
  }

  const preparedPublic = validatedRequest.candidate.kind === 'public'
    ? await preparePublicRateOutsideLock({
        siteId,
        scope: validatedRequest.scope,
        eligibility,
        utilityName: site.name,
        utilityChoice: site.choice ?? null,
        siteCurrency,
        timezone,
        todaySiteLocal: today,
        label: validatedRequest.candidate.label,
        effectiveFrom: validatedRequest.effectiveFrom,
        effectiveTo: validatedRequest.effectiveTo,
        now,
        urdb,
        monthlyUsage,
      })
    : null;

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
  const { now: getNow, repo, urdb, monthlyUsage } = resolveServiceDeps(deps);
  const now = getNow();

  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');

  const timezone = site.timezone || 'UTC';
  const siteCurrency = (site.currency || 'USD').trim().toUpperCase();
  const today = siteLocalDateString(now, timezone);
  const eligibility = siteEligibilityFromContext(site);

  const commit = validateTariffSelectionCommit(rawCommit, today);
  if (commit.scope === 'reference' && commit.candidate.kind === 'restore_tesla') {
    throw new TariffValidationError('Tesla restoration is only available for your rate plan.');
  }

  const publicRate = commit.candidate.kind === 'public'
    ? await preparePublicRateOutsideLock({
        siteId,
        scope: commit.scope,
        eligibility,
        utilityName: site.name,
        utilityChoice: site.choice ?? null,
        siteCurrency,
        timezone,
        todaySiteLocal: today,
        label: commit.candidate.label,
        effectiveFrom: commit.effectiveFrom,
        effectiveTo: commit.effectiveTo,
        now,
        urdb,
        monthlyUsage,
      })
    : undefined;

  return repo.commitReviewedSelection(siteId, {
    userId,
    commit,
    publicRate,
    resolvePublicPlan: buildResolvedPublicPlan,
    deriveEligibility: ({ rateCountry }) => deriveRatePlanEligibility(rateCountry),
    now,
  });
}
