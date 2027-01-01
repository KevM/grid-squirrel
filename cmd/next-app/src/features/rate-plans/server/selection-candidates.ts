import type { RatePlanEligibility } from '@/lib/db-types';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { type CandidateRevision, type ConversionInputsRecord } from './tariff-selection';
import type { UrdbRate } from '@/lib/urdb/types';
import type { TariffReviewPlanSnapshot, TariffSeasonInput, TariffSelectionCommit } from '@/features/rate-plans/contracts/tariff-contract';
import { compileSeasonsToParsedTariff } from '@/features/rate-plans/domain/tariff-timeline';
import { type ApplyTariffSelectionCandidate } from './apply-selection';

export interface SitePublicConversionContext {
  fallbackSellRate: number;
  hasTeslaSellFallback: boolean;
  hasActualSellFallback?: boolean;
}

export interface ResolvedPublicCandidatePlan {
  candidatePlan: TariffReviewPlanSnapshot;
  applyCandidate: Extract<ApplyTariffSelectionCandidate, { kind: 'public' }>;
  conversionInputs: ConversionInputsRecord;
}

type PreparedPublicRevision = Pick<CandidateRevision, 'effectiveFrom' | 'effectiveTo'> & {
  rate: UrdbRate;
  label: string;
  revisionStart: string;
};

export interface PreparedPublicSelection {
  rate: UrdbRate;
  preLockUtilityName: string;
  medianMonthlyKwh: number | null;
  revisions?: PreparedPublicRevision[];
}

type PublicSelectionConversionContext = SitePublicConversionContext & {
  siteCurrency: string;
  utilityName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  todaySiteLocal: string;
};

type ResolvePublicPlan = (ctx: PublicSelectionConversionContext & {
  rate: UrdbRate;
  medianMonthlyKwh: number | null;
}) => ResolvedPublicCandidatePlan;

export type ResolvedPublicRevision = CandidateRevision & Pick<ResolvedPublicCandidatePlan, 'applyCandidate' | 'conversionInputs'>;

export function resolvePublicSelectionPlans(
  selection: PreparedPublicSelection,
  resolve: ResolvePublicPlan,
  context: PublicSelectionConversionContext,
  comparisonSellRates?: ReadonlyMap<string, number | null>
): { candidate: ResolvedPublicRevision; revisions?: ResolvedPublicRevision[] } {
  const resolveRevision = ({ rate, effectiveFrom, effectiveTo, label, revisionStart }: Omit<PreparedPublicRevision, 'revisionStart'> & { revisionStart?: string }): ResolvedPublicRevision => {
    const actualSellRate = comparisonSellRates?.get(effectiveFrom) ?? null;
    const fallback = comparisonSellRates
      ? { fallbackSellRate: actualSellRate ?? 0, hasTeslaSellFallback: false, hasActualSellFallback: actualSellRate !== null }
      : context;
    const { candidatePlan, applyCandidate, conversionInputs } = resolve({
      ...context, ...fallback, rate, effectiveFrom, effectiveTo, medianMonthlyKwh: selection.medianMonthlyKwh,
    });
    // The guide can borrow prices from another revision when a filing is unreadable.
    // Keep the covered revision's identity even when its prices come from a different filing.
    const identity = { urdbLabel: label, ...(revisionStart !== undefined ? { revisionStart } : {}) };
    return {
      effectiveFrom,
      effectiveTo,
      plan: { ...candidatePlan, ...identity },
      applyCandidate: { ...applyCandidate, ...identity },
      conversionInputs,
    };
  };
  const revisions = selection.revisions?.map(resolveRevision);
  const candidate = revisions?.[0] ?? resolveRevision({ ...context, rate: selection.rate, label: selection.rate.label });
  return { candidate, revisions };
}

export interface CommitReviewedSelectionInput {
  userId: string;
  commit: TariffSelectionCommit;
  publicRate?: PreparedPublicSelection;
  resolvePublicPlan: ResolvePublicPlan;
  deriveEligibility?: (ctx: {
    rateCountry: string | null;
  }) => RatePlanEligibility;
  now?: Date;
}

export function buildManualCandidateSnapshot(name: string, seasons: TariffSeasonInput[]): TariffReviewPlanSnapshot {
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
