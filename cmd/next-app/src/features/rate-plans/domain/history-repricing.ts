import { addCalendarDays } from '@/lib/calendar-day';
import type { TariffReviewAffectedInterval, TariffSelectionScope } from '../contracts/tariff-contract';
import { maxStart } from './period-dates';
import { REATTRIBUTION_HISTORY_START } from './tariff-timeline';

/**
 * The first plan prices earlier history. Later gaps inherit the preceding plan.
 * A null next start means no plan follows. An absent lookup leaves the end unchanged.
 */
export function expandRepricingRange(
  from: string, to: string | null, earliest: string | undefined, next: string | null | undefined,
) {
  const recalculatesFromHistoryStart = earliest !== undefined && from <= earliest;
  const fromDate = recalculatesFromHistoryStart ? REATTRIBUTION_HISTORY_START : from;
  let toDate = to;
  if (next === null) toDate = null;
  else if (to && next && next > addCalendarDays(to, 1)) toDate = addCalendarDays(next, -1);
  return { fromDate, toDate, recalculatesFromHistoryStart };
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
export function computeRecalculation(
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
  const requestedTo = actionable[actionable.length - 1].effectiveTo;
  let nextFrom: string | null = null;
  if (requestedTo !== null) {
    // A span that continues after the edit leaves a fragment starting the next day.
    const dayAfter = addCalendarDays(requestedTo, 1);
    nextFrom = existingSpans
      .filter(span => span.effectiveTo === null || span.effectiveTo >= dayAfter)
      .map(span => maxStart(span.effectiveFrom, dayAfter))
      .reduce<string | null>((min, from) => (min === null || from < min ? from : min), null);
  }
  // With no existing plans the new plan becomes the first one.
  const { fromDate, toDate, recalculatesFromHistoryStart } = expandRepricingRange(
    requestedFrom, requestedTo, earliestExisting ?? requestedFrom, nextFrom,
  );
  if (fromDate > todaySiteLocal) return NO_RECALCULATION;
  return {
    recalculatesHistory: true,
    recalculatesFromHistoryStart,
    recalculationRange: { fromDate, toDate: toDate === null || toDate > todaySiteLocal ? null : toDate },
  };
}
