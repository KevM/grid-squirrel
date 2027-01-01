import { addCalendarDays } from '@/lib/calendar-day';
import { isFixedRate } from '@/features/rate-plans/domain/urdb/convert';
import { newerRevision, walkSupersedes, type RevisionSpan } from '@/features/rate-plans/domain/urdb/match';
import { normalizeUtilityName } from '@/lib/urdb/utility-lookup';
import type { UrdbRate } from '@/lib/urdb/types';
import { type UrdbApi } from './memoised-api';

export const MAX_REVISIONS = 80;
// The owner's followed fixed plan owns the comparison from `followedFrom`; the utility defaults keep the days before it.
export function referenceDesiredSpans(
  defaults: RevisionSpan[],
  followed: RevisionSpan[],
  followedFrom: string | null,
  canMerge: (before: RevisionSpan, after: RevisionSpan) => boolean = () => true
): RevisionSpan[] {
  if (!followedFrom) return defaults;
  const before = defaults
    .filter(span => span.effectiveFrom < followedFrom)
    .map(span => span.effectiveTo === null || span.effectiveTo >= followedFrom ? { ...span, effectiveTo: addCalendarDays(followedFrom, -1) } : span);
  const from = followed
    .filter(span => span.effectiveTo === null || span.effectiveTo >= followedFrom)
    .map(span => span.effectiveFrom < followedFrom ? { ...span, effectiveFrom: followedFrom } : span);
  // The owner's range may start before the label's oldest known revision; that revision applies back to it.
  const oldest = from.reduce<number>((best, span, index) => best < 0 || span.effectiveFrom < from[best].effectiveFrom ? index : best, -1);
  if (oldest >= 0 && from[oldest].effectiveFrom > followedFrom) from[oldest] = { ...from[oldest], effectiveFrom: followedFrom };
  // Keep a single continuous span when the default and followed plan share a revision at the boundary.
  return [...before, ...from].reduce<RevisionSpan[]>((merged, span) => {
    const last = merged.at(-1);
    if (last && last.rate.label === span.rate.label && last.effectiveTo !== null && addCalendarDays(last.effectiveTo, 1) === span.effectiveFrom && canMerge(last, span)) merged[merged.length - 1] = { ...last, effectiveTo: span.effectiveTo };
    else merged.push(span);
    return merged;
  }, []);
}
/** Loads the fixed revisions that the estimate refresh can lay for an open comparison choice. */
export async function followedFixedRevisions(
  chosen: UrdbRate,
  inEffect: UrdbRate[],
  fetchByLabel: UrdbApi['rateByLabel'],
  timeZone: string
): Promise<RevisionSpan[]> {
  const newest = await newerRevision(chosen, inEffect, fetchByLabel) ?? chosen;
  const revisions = await walkSupersedes(newest, fetchByLabel, { endBefore: null, maxSteps: MAX_REVISIONS, timeZone });
  return revisions.filter(span => isFixedRate(span.rate));
}

// URDB lists some utilities under an alias ("We energies") whose rates it files under another name
// ("Wisconsin Electric Power Co"), so accept the names of the rates URDB lists for the stored utility.
export function ownerPlanMatchesUtility(selected: UrdbRate | null, utilityName: string, inEffect: UrdbRate[]): boolean {
  if (!selected) return false;
  const names = new Set([utilityName, ...inEffect.map(rate => rate.utility)].map(normalizeUtilityName));
  return names.has(normalizeUtilityName(selected.utility));
}
