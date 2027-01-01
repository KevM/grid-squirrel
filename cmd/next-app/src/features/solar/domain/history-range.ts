import { Temporal } from '@js-temporal/polyfill';
import type { SiteSolarLayoutRow } from '../contracts/layout';

const SLICE_DAYS = 3;
export const RECENT_DAYS = 14;
export const INITIAL_CHECKPOINT_DAYS = 90;
const MAX_DAYS_BACK = 365;
const COARSE_CHECKPOINTS = [60, 90, 180, MAX_DAYS_BACK] as const;

export function hasUsableLocation(layout: SiteSolarLayoutRow | null): layout is SiteSolarLayoutRow & {
  latitude: number;
  longitude: number;
} {
  return layout !== null && layout.latitude !== null && layout.longitude !== null;
}

export function hasHighConfidenceLayout(layout: SiteSolarLayoutRow | null): boolean {
  return layout?.result?.status === 'detected' && layout.result.confidence === 'high';
}

export function isCoarseCheckpointCrossed(
  prevSortedDays: number | null,
  checkedDays: number,
  atBound: boolean,
): boolean {
  if (atBound) return true;
  const prev = prevSortedDays ?? 0;
  return COARSE_CHECKPOINTS.some(checkpoint => prev < checkpoint && checkedDays >= checkpoint);
}

function addDaysToDayString(day: string, delta: number): string {
  return Temporal.PlainDate.from(day).add({ days: delta }).toString();
}

export function daysBetween(fromDay: string, toDay: string): number {
  const from = Temporal.PlainDate.from(fromDay);
  const to = Temporal.PlainDate.from(toDay);
  return from.until(to, { largestUnit: 'days' }).days;
}

// Walk backwards over site calendar labels. Only the importer needs zoned instants.
export function historyRange(checkedUntil: string, historyStart: string | null) {
  const oneYearBound = addDaysToDayString(checkedUntil, -MAX_DAYS_BACK);
  const bound = historyStart && historyStart > oneYearBound ? historyStart : oneYearBound;
  function startBefore(end: string, days: number) {
    const start = addDaysToDayString(end, -days);
    return start > bound ? start : bound;
  }
  return {
    bound,
    oneYearBound,
    sliceStart: (end: string) => startBefore(end, SLICE_DAYS),
    archiveTarget(oldest: string, layout: SiteSolarLayoutRow | null) {
      const checked = daysBetween(oldest, checkedUntil);
      const days = hasHighConfidenceLayout(layout)
        ? RECENT_DAYS
        : !hasUsableLocation(layout)
          ? INITIAL_CHECKPOINT_DAYS
          : (COARSE_CHECKPOINTS.find(day => day > checked) ?? MAX_DAYS_BACK);
      const target = startBefore(checkedUntil, days);
      return target < oldest ? target : null;
    },
  };
}

// Only advance through the contiguous stored suffix, regardless of window order.
export function storedThrough(
  target: string, oldest: string, missing: readonly { end: Date }[], dayOf: (end: Date) => string,
) {
  if (!missing.length) return target;
  const newest = missing.reduce((latest, win) => win.end > latest ? win.end : latest, missing[0].end);
  const day = dayOf(newest);
  return day < oldest && day >= target ? day : oldest;
}
