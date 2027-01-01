import { addCalendarDays } from '@/lib/calendar-day';

export function effectiveDateBounds(today: string) {
  return { min: '2015-01-01', today, maxStart: addCalendarDays(today, 365) };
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
