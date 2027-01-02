import { addCalendarDays } from '@/lib/calendar-day';

export const RATE_PLAN_HISTORY_START = '2015-01-01';

export function spanContainsDate(from: string, to: string | null, date: string): boolean {
  return from <= date && (to === null || to >= date);
}

export function effectiveDateBounds(today: string) {
  return { min: RATE_PLAN_HISTORY_START, today, maxStart: addCalendarDays(today, 365) };
}

/** Site-local dates are inclusive. A null end sorts after every finite date. */
export function cmpEnd(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return a < b ? -1 : 1;
}

export function minEnd(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
}

export function maxStart(a: string, b: string): string {
  return a >= b ? a : b;
}

export function spansOverlap(aFrom: string, aTo: string | null, bFrom: string, bTo: string | null): boolean {
  if (aTo !== null && aTo < bFrom) return false;
  if (bTo !== null && bTo < aFrom) return false;
  return true;
}

export function maxEnd(a: string | null, b: string | null): string | null {
  if (a === null || b === null) return null;
  return a >= b ? a : b;
}

export function minDate(a: string, b: string): string {
  return a <= b ? a : b;
}

export function clipPeriod(
  period: { effectiveFrom: string; effectiveTo: string | null },
  from: string,
  to: string | null,
) {
  const effectiveFrom = maxStart(period.effectiveFrom, from);
  const effectiveTo = minEnd(period.effectiveTo, to);
  return effectiveTo !== null && effectiveFrom > effectiveTo ? null : { effectiveFrom, effectiveTo };
}

type Period = { effectiveFrom: string; effectiveTo: string | null };

/** null leaves the row intact. An empty array means the replacement consumes it entirely. */
export function remainingPeriods(span: Period, replacement: Period): Period[] | null {
  const { effectiveFrom, effectiveTo } = replacement;
  if (!spansOverlap(span.effectiveFrom, span.effectiveTo, effectiveFrom, effectiveTo)) return null;
  const remaining: Period[] = [];
  if (span.effectiveFrom < effectiveFrom) {
    remaining.push({ effectiveFrom: span.effectiveFrom, effectiveTo: addCalendarDays(effectiveFrom, -1) });
  }
  if (effectiveTo !== null && cmpEnd(span.effectiveTo, effectiveTo) > 0) {
    remaining.push({ effectiveFrom: addCalendarDays(effectiveTo, 1), effectiveTo: span.effectiveTo });
  }
  return remaining;
}

/** Cut a review wherever the original, candidate or restoration plan changes. */
export function reviewPeriods(range: Period, spans: readonly Period[]): Period[] {
  const starts = new Set([range.effectiveFrom]);
  for (const span of spans) {
    const clipped = clipPeriod(span, range.effectiveFrom, range.effectiveTo);
    if (!clipped) continue;
    starts.add(clipped.effectiveFrom);
    if (clipped.effectiveTo !== null && clipped.effectiveTo !== range.effectiveTo) {
      starts.add(addCalendarDays(clipped.effectiveTo, 1));
    }
  }
  return [...starts].sort().map((effectiveFrom, index, dates) => ({
    effectiveFrom,
    effectiveTo: index + 1 < dates.length ? addCalendarDays(dates[index + 1], -1) : range.effectiveTo,
  }));
}

export function containsPeriod(range: Period, span: Period): boolean {
  return span.effectiveFrom >= range.effectiveFrom && cmpEnd(span.effectiveTo, range.effectiveTo) <= 0;
}

/** Check the entire supplied set. Callers decide whether to include overlapping or contained rows. */
export function coversPeriodExactly(range: Period, spans: readonly Period[]): boolean {
  const sorted = [...spans].sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom));
  if (sorted[0]?.effectiveFrom !== range.effectiveFrom || sorted.at(-1)?.effectiveTo !== range.effectiveTo) return false;
  return sorted.every((span, index) => {
    if (index === 0) return true;
    const previousEnd = sorted[index - 1].effectiveTo;
    return previousEnd !== null && addCalendarDays(previousEnd, 1) === span.effectiveFrom;
  });
}
