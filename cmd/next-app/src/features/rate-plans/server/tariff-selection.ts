import { REATTRIBUTION_HISTORY_START } from '../domain/tariff-timeline';
import type {
  TariffApproximationNote,
  TariffIntervalRestorationProvenance,
  TariffRestorationOriginalRef,
  TariffReviewAffectedInterval,
  TariffReviewAffectedIntervalKind,
  TariffReviewPlanSnapshot,
  TariffReviewUnchangedPeriod,
  TariffSelectionPreviewResponse,
  TariffSelectionRequest,
  TariffSelectionScope,
} from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays } from '@/lib/calendar-day';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import { validateTariffSelectionRequest } from '../domain/selection-request';
import { compareTariffSeasons } from '../domain/season-comparison';
import { computeTariffSelectionReviewHash, type ConversionInputsRecord, type FollowedReferencePlan } from './review-hash';

export type { ConversionInputsRecord, FollowedReferencePlan } from './review-hash';

const UNAVAILABLE_RESTORATION_REASON = 'No saved Tesla rate plan exists for this date range.';

export interface ExistingTimelineSpanInput {
  effectiveFrom: string;
  effectiveTo: string | null;
  plan: TariffReviewPlanSnapshot;
  /** Saved Tesla original preserved by an earlier override on this span, if any. */
  preservedTeslaOriginal?: TariffRestorationOriginalRef | null;
}

export interface RestorationTargetSpanInput {
  effectiveFrom: string;
  effectiveTo: string | null;
  original: TariffRestorationOriginalRef;
  plan: TariffReviewPlanSnapshot;
}

export type CandidateRevision = Pick<ExistingTimelineSpanInput, 'effectiveFrom' | 'effectiveTo' | 'plan'>;
export interface TariffSelectionReviewInput {
  siteId: string;
  timezone: string;
  currency: string;
  todaySiteLocal: string;
  holidaysUseWeekendSchedule?: boolean;
  request: TariffSelectionRequest;
  existingSpans: ExistingTimelineSpanInput[];
  /** Resolved candidate plan for 'public', 'manual', or single-original 'restore_tesla'. */
  candidatePlan?: TariffReviewPlanSnapshot | null;
  candidateRevisions?: CandidateRevision[];
  followedReference?: FollowedReferencePlan;
  /** Interval-scoped saved Tesla originals when `request.candidate.kind === 'restore_tesla'`. */
  restorationTargets?: RestorationTargetSpanInput[];
  /** Optional site eligibility state folded into `reviewHash`. */
  eligibility?: string | null;
  /** Optional public-plan conversion inputs folded into `reviewHash`. */
  conversionInputs?: ConversionInputsRecord;
  /** Allow non-half-hour boundaries (used by AI handoff for existing Tesla schedules). */
  allowMinuteResolution?: boolean;
}

function cmpEnd(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

function minEnd(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
}

function maxStart(a: string, b: string): string {
  return a >= b ? a : b;
}

function spansOverlap(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean {
  if (aTo !== null && aTo < bFrom) return false;
  if (bTo !== null && bTo < aFrom) return false;
  return true;
}

function spanContainsDate(from: string, to: string | null, date: string): boolean {
  return from <= date && (to === null || to >= date);
}

/** An open-ended utility plan chosen for the comparison means "this plan": its later revisions are followed. */
export function followsUtilityPlan(request: { scope: TariffSelectionScope; candidate: { kind: string }; effectiveTo: string | null }): boolean {
  return request.scope === 'reference' && request.candidate.kind === 'public' && request.effectiveTo === null;
}

/** An open-ended owner choice starting on or before the followed range replaces the follow; closed ranges never do (owner rows outrank estimates). */
export function supersedesFollowedLabel(effectiveFrom: string, effectiveTo: string | null, followedFrom: string | null): boolean {
  return effectiveTo === null && followedFrom !== null && effectiveFrom <= followedFrom;
}

function buildPreservedOriginalForSpan(
  span: ExistingTimelineSpanInput | undefined,
  segFrom: string,
  segTo: string | null
): TariffRestorationOriginalRef | null {
  if (!span) return null;
  if (span.plan.source === 'tesla' && span.plan.tariffId !== null) {
    return {
      originalSelectionId: span.plan.selectionId,
      tariffId: span.plan.tariffId,
      name: span.plan.name,
      version: span.plan.version,
      contentHash: span.plan.contentHash,
      effectiveFrom: segFrom,
      effectiveTo: segTo,
    };
  }
  if (span.preservedTeslaOriginal) {
    return {
      ...span.preservedTeslaOriginal,
      effectiveFrom: segFrom,
      effectiveTo: segTo,
    };
  }
  return null;
}

function dedupeApproximationNotes(notes: TariffApproximationNote[]): TariffApproximationNote[] {
  const seen = new Set<string>();
  const out: TariffApproximationNote[] = [];
  for (const note of notes) {
    const key = `${note.kind}\0${note.message}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(note);
    }
  }
  return out;
}

function resolveRestorationTargets(
  request: TariffSelectionRequest,
  candidatePlan: TariffReviewPlanSnapshot | null | undefined,
  restorationTargets: RestorationTargetSpanInput[] | undefined
): RestorationTargetSpanInput[] {
  if (request.candidate.kind !== 'restore_tesla') {
    return [];
  }
  if (restorationTargets !== undefined) {
    return [...restorationTargets].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  }
  if (candidatePlan && candidatePlan.tariffId !== null) {
    return [
      {
        effectiveFrom: request.effectiveFrom,
        effectiveTo: request.effectiveTo,
        original: {
          originalSelectionId: request.candidate.originalSelectionId,
          tariffId: candidatePlan.tariffId,
          name: candidatePlan.name,
          version: candidatePlan.version,
          contentHash: candidatePlan.contentHash,
          effectiveFrom: request.effectiveFrom,
          effectiveTo: request.effectiveTo,
        },
        plan: candidatePlan,
      },
    ];
  }
  return [];
}

/**
 * The plan billing uses for a day in a gap: the nearest earlier plan by end date, else (before
 * every plan) the earliest. Same pick as `resolveTariffForDate` and `pickActivePeriodForDate`.
 */
function fallbackPlanForGap(
  spans: ReadonlyArray<ExistingTimelineSpanInput>,
  date: string
): TariffReviewPlanSnapshot | null {
  let nearest: ExistingTimelineSpanInput | null = null;
  for (const span of spans) {
    if (span.effectiveTo !== null && span.effectiveTo < date && (nearest === null || span.effectiveTo > (nearest.effectiveTo as string))) {
      nearest = span;
    }
  }
  if (nearest) return nearest.plan;
  const earliest = [...spans].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
  return earliest?.plan ?? null;
}

function collectBoundaryStarts(
  reqFrom: string,
  reqTo: string | null,
  spans: ReadonlyArray<{ effectiveFrom: string; effectiveTo: string | null }>
): string[] {
  const starts = new Set<string>([reqFrom]);
  for (const span of spans) {
    if (!spansOverlap(span.effectiveFrom, span.effectiveTo, reqFrom, reqTo)) {
      continue;
    }
    const clippedFrom = maxStart(span.effectiveFrom, reqFrom);
    const clippedTo = minEnd(span.effectiveTo, reqTo);
    starts.add(clippedFrom);
    if (clippedTo !== null && (reqTo === null || clippedTo < reqTo)) {
      starts.add(addCalendarDays(clippedTo, 1));
    }
  }
  return [...starts].sort((a, b) => a.localeCompare(b));
}

type Recalculation = {
  recalculatesHistory: boolean;
  recalculatesFromHistoryStart: boolean;
  recalculationRange: { fromDate: string; toDate: string | null } | null;
};

const NO_RECALCULATION: Recalculation = {
  recalculatesHistory: false,
  recalculatesFromHistoryStart: false,
  recalculationRange: null,
};

/**
 * The dates the commit reprices, widened by the same fallback rules as
 * `enqueueReattributionOnClient`: days before the earliest plan are priced from it, and days in
 * a gap after the range are priced from the plan before them.
 */
function computeRecalculation(
  scope: TariffSelectionScope,
  todaySiteLocal: string,
  affectedIntervals: TariffReviewAffectedInterval[],
  existingSpans: ReadonlyArray<{ effectiveFrom: string; effectiveTo: string | null }>
): Recalculation {
  if (scope !== 'actual') return NO_RECALCULATION;
  const actionable = affectedIntervals.filter(interval => interval.kind !== 'restore_unavailable');
  if (actionable.length === 0) return NO_RECALCULATION;

  const requestedFrom = actionable[0].effectiveFrom;
  const earliestExisting = existingSpans.reduce<string | null>(
    (min, span) => (min === null || span.effectiveFrom < min ? span.effectiveFrom : min),
    null
  );
  const recalculatesFromHistoryStart = earliestExisting === null || requestedFrom <= earliestExisting;
  const fromDate = recalculatesFromHistoryStart ? REATTRIBUTION_HISTORY_START : requestedFrom;
  if (fromDate > todaySiteLocal) return NO_RECALCULATION;

  let toDate = actionable[actionable.length - 1].effectiveTo;
  if (toDate !== null) {
    const dayAfter = addCalendarDays(toDate, 1);
    const nextFrom = existingSpans
      .filter(span => span.effectiveTo === null || span.effectiveTo >= dayAfter)
      .map(span => maxStart(span.effectiveFrom, dayAfter))
      .reduce<string | null>((min, from) => (min === null || from < min ? from : min), null);
    if (nextFrom === null) toDate = null;
    else if (nextFrom > dayAfter) toDate = addCalendarDays(nextFrom, -1);
  }
  return {
    recalculatesHistory: true,
    recalculatesFromHistoryStart,
    recalculationRange: { fromDate, toDate: toDate === null || toDate > todaySiteLocal ? null : toDate },
  };
}

/**
 * Pure review builder shared by preview and commit. Validates explicit effective dates,
 * splits the requested range at existing-plan, candidate revision, and restoration-original boundaries,
 * aligns season and weekday/weekend time rows on buy and sell rates, identifies unchanged
 * outside periods, captures restoration provenance, and computes a deterministic reviewHash.
 */
export function buildTariffSelectionPreview(
  input: TariffSelectionReviewInput
): TariffSelectionPreviewResponse {
  if (!input.siteId || input.siteId.trim().length === 0) {
    throw new TariffValidationError('siteId is required');
  }
  const validatedRequest = validateTariffSelectionRequest(input.request, input.todaySiteLocal, {
    allowMinuteResolution: input.allowMinuteResolution,
  });
  const { scope, candidate, effectiveFrom, effectiveTo } = validatedRequest;
  const holidaysUseWeekendSchedule = input.holidaysUseWeekendSchedule ?? true;

  if (candidate.kind !== 'restore_tesla' && !input.candidatePlan) {
    throw new TariffValidationError('A resolved candidate rate plan is required to build a review');
  }

  const sortedExisting = [...input.existingSpans].sort((a, b) =>
    a.effectiveFrom.localeCompare(b.effectiveFrom)
  );
  const resolvedRestorationTargets = resolveRestorationTargets(
    validatedRequest,
    input.candidatePlan,
    input.restorationTargets
  );

  // Build unchanged outside periods (completely outside + trimmed remnants of overlapping spans).
  const unchangedOutsidePeriods: TariffReviewUnchangedPeriod[] = [];
  for (const span of sortedExisting) {
    if (!spansOverlap(span.effectiveFrom, span.effectiveTo, effectiveFrom, effectiveTo)) {
      unchangedOutsidePeriods.push({
        effectiveFrom: span.effectiveFrom,
        effectiveTo: span.effectiveTo,
        relation: span.effectiveFrom < effectiveFrom ? 'before_range' : 'after_range',
        wasTrimmed: false,
        originalEffectiveFrom: span.effectiveFrom,
        originalEffectiveTo: span.effectiveTo,
        plan: span.plan,
      });
      continue;
    }
    if (span.effectiveFrom < effectiveFrom) {
      unchangedOutsidePeriods.push({
        effectiveFrom: span.effectiveFrom,
        effectiveTo: addCalendarDays(effectiveFrom, -1),
        relation: 'before_range',
        wasTrimmed: true,
        originalEffectiveFrom: span.effectiveFrom,
        originalEffectiveTo: span.effectiveTo,
        plan: span.plan,
      });
    }
    if (effectiveTo !== null && cmpEnd(span.effectiveTo, effectiveTo) > 0) {
      unchangedOutsidePeriods.push({
        effectiveFrom: addCalendarDays(effectiveTo, 1),
        effectiveTo: span.effectiveTo,
        relation: 'after_range',
        wasTrimmed: true,
        originalEffectiveFrom: span.effectiveFrom,
        originalEffectiveTo: span.effectiveTo,
        plan: span.plan,
      });
    }
  }
  unchangedOutsidePeriods.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));

  const segmentStarts = collectBoundaryStarts(effectiveFrom, effectiveTo, [
    ...sortedExisting,
    ...resolvedRestorationTargets,
    ...(input.candidateRevisions ?? []),
  ]);

  const affectedIntervals: TariffReviewAffectedInterval[] = [];
  const preservedOriginals: TariffRestorationOriginalRef[] = [];
  const restoredOriginals: TariffRestorationOriginalRef[] = [];
  const unavailableRanges: Array<{ effectiveFrom: string; effectiveTo: string | null; reason: string }> = [];
  const collectedNotes: TariffApproximationNote[] = [];

  const candidatePlans = input.candidateRevisions?.map(revision => revision.plan) ?? (input.candidatePlan ? [input.candidatePlan] : []);
  collectedNotes.push(...candidatePlans.flatMap(plan => plan.approximationNotes));

  for (let i = 0; i < segmentStarts.length; i++) {
    const segFrom = segmentStarts[i];
    const segTo = i + 1 < segmentStarts.length ? addCalendarDays(segmentStarts[i + 1], -1) : effectiveTo;
    const existingMatch = sortedExisting.find(span => spanContainsDate(span.effectiveFrom, span.effectiveTo, segFrom));
    // A gap in the actual timeline is billed with a borrowed plan, so compare against that.
    const fallbackPlan = !existingMatch && scope === 'actual' ? fallbackPlanForGap(sortedExisting, segFrom) : null;
    const beforePlan = existingMatch?.plan ?? fallbackPlan;
    // The comparison can hide a replaced plan's day-specific rates as easily as a new one's.
    if (beforePlan) collectedNotes.push(...beforePlan.approximationNotes.filter(n => n.kind === 'day_specific_schedule'));

    let afterPlan: TariffReviewPlanSnapshot | null;
    let kind: TariffReviewAffectedIntervalKind;
    let restoration: TariffIntervalRestorationProvenance;

    if (candidate.kind === 'restore_tesla') {
      const target = resolvedRestorationTargets.find(t => spanContainsDate(t.effectiveFrom, t.effectiveTo, segFrom));
      if (target) {
        afterPlan = target.plan;
        kind = 'restore';
        const clippedOriginal: TariffRestorationOriginalRef = {
          ...target.original,
          effectiveFrom: segFrom,
          effectiveTo: segTo,
        };
        restoration = { status: 'restoring_original', original: clippedOriginal };
        restoredOriginals.push(clippedOriginal);
        collectedNotes.push(...target.plan.approximationNotes);
      } else {
        // Applying writes only the restoration targets, so these dates keep the plan they have.
        afterPlan = beforePlan;
        kind = 'restore_unavailable';
        restoration = { status: 'unavailable', reason: UNAVAILABLE_RESTORATION_REASON };
        unavailableRanges.push({
          effectiveFrom: segFrom,
          effectiveTo: segTo,
          reason: UNAVAILABLE_RESTORATION_REASON,
        });
      }
    } else {
      afterPlan = input.candidateRevisions
        ? input.candidateRevisions.find(span => spanContainsDate(span.effectiveFrom, span.effectiveTo, segFrom))?.plan ?? null
        : input.candidatePlan ?? null;
      kind = existingMatch ? 'replace' : 'fill_gap';
      const preserved = buildPreservedOriginalForSpan(existingMatch, segFrom, segTo);
      if (preserved) {
        restoration = { status: 'preserves_tesla_original', original: preserved };
        preservedOriginals.push(preserved);
      } else {
        restoration = { status: 'not_applicable' };
      }
    }

    const seasons = compareTariffSeasons(
      beforePlan ? beforePlan.seasons : null,
      afterPlan ? afterPlan.seasons : null,
      { effectiveFrom: segFrom, effectiveTo: segTo }
    );
    const hasBuyRateChanges = seasons.some(s => s.hasBuyRateChanges);
    const hasSellRateChanges = seasons.some(s => s.hasSellRateChanges);
    const hasPeriodNameChanges = seasons.some(s => s.hasPeriodNameChanges);

    affectedIntervals.push({
      effectiveFrom: segFrom,
      effectiveTo: segTo,
      kind,
      before: beforePlan,
      beforeIsFallback: fallbackPlan !== null,
      after: afterPlan,
      seasons,
      hasBuyRateChanges,
      hasSellRateChanges,
      hasRateChanges: hasBuyRateChanges || hasSellRateChanges,
      hasPeriodNameChanges,
      restoration,
    });
  }

  const { recalculatesHistory, recalculatesFromHistoryStart, recalculationRange } = computeRecalculation(
    scope,
    input.todaySiteLocal,
    affectedIntervals,
    input.existingSpans
  );

  const distinctRestoredTariffIds = new Set(restoredOriginals.map(o => o.tariffId));
  const resolvedCandidatePlan: TariffReviewPlanSnapshot | null =
    candidate.kind === 'restore_tesla'
      ? distinctRestoredTariffIds.size === 1
        ? (affectedIntervals.find(i => i.kind === 'restore')?.after ?? null)
        : null
      : (input.candidatePlan ?? null);

  const reviewHash = computeTariffSelectionReviewHash({
    siteId: input.siteId,
    scope,
    request: validatedRequest,
    currency: input.currency,
    timezone: input.timezone,
    holidaysUseWeekendSchedule,
    eligibility: input.eligibility ?? null,
    conversionInputs: input.conversionInputs ?? null,
    followedReference: scope === 'reference' ? input.followedReference ?? { label: null, from: null } : undefined,
    recalculatesHistory,
    recalculationRange,
    candidatePlan: resolvedCandidatePlan,
    affectedIntervals,
    unchangedOutsidePeriods,
  });

  const hasBuyRateChanges = affectedIntervals.some(i => i.hasBuyRateChanges);
  const hasSellRateChanges = affectedIntervals.some(i => i.hasSellRateChanges);
  const hasPeriodNameChanges = affectedIntervals.some(i => i.hasPeriodNameChanges);

  return {
    reviewHash,
    siteId: input.siteId,
    scope,
    effectiveFrom,
    effectiveTo,
    currency: input.currency,
    unit: 'kWh',
    timezone: input.timezone,
    holidaysUseWeekendSchedule,
    recalculatesHistory,
    recalculatesFromHistoryStart,
    recalculationRange,
    affectsPowerwallPlan: false,
    candidatePlan: resolvedCandidatePlan,
    affectedIntervals,
    unchangedOutsidePeriods,
    restoration: {
      preservedOriginals,
      restoredOriginals,
      unavailableRanges,
      canApplyRestoration: candidate.kind === 'restore_tesla' && restoredOriginals.length > 0,
    },
    approximationNotes: dedupeApproximationNotes(collectedNotes),
    summary: {
      hasBuyRateChanges,
      hasSellRateChanges,
      hasRateChanges: hasBuyRateChanges || hasSellRateChanges,
      hasPeriodNameChanges,
      fillsGap: affectedIntervals.some(i => i.kind === 'fill_gap' && i.after !== null),
      replacesExistingPlan: affectedIntervals.some(i => i.kind === 'replace' || i.kind === 'restore'),
    },
  };
}
