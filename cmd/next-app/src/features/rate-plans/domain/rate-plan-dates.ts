import { isCalendarDate } from '@/lib/calendar-date';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import type { TariffPeriodDTO } from '../contracts/tariff-contract';
import { effectiveDateBounds } from './period-dates';

export interface DateBounds {
  min: string;
  /** Today on the site's calendar. */
  today: string;
  maxStart: string;
}

export function dateBounds(timeZone: string, now: Date = new Date()): DateBounds {
  const today = siteLocalDateString(now, timeZone);
  return effectiveDateBounds(today);
}

export type EndChoice = 'unset' | 'ongoing' | 'date';

/** The owner's date choices as typed: empty strings until chosen. */
export interface DateDraft {
  start: string;
  endChoice: EndChoice;
  endDate: string;
}

export const EMPTY_DATES: DateDraft = { start: '', endChoice: 'unset', endDate: '' };

export function formatCalendarDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  if (!y || !m || !d) return ymd;
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
}

/** Why the dates can't be reviewed yet, or null when they can. */
export function datesProblem(draft: DateDraft, bounds: DateBounds): string | null {
  if (!isCalendarDate(draft.start)) return 'Choose a start date.';
  if (draft.start < bounds.min || draft.start > bounds.maxStart) {
    return `Choose a start date from ${formatCalendarDate(bounds.min)} to ${formatCalendarDate(bounds.maxStart)}.`;
  }
  if (draft.endChoice === 'unset') return 'Choose an end date, or choose Ongoing.';
  if (draft.endChoice === 'date') {
    if (!isCalendarDate(draft.endDate)) return 'Choose an end date, or choose Ongoing.';
    if (draft.endDate < draft.start) return 'The end date must be on or after the start date.';
  }
  return null;
}

/** Site-calendar dates once both are chosen and valid. `to: null` is an explicit ongoing range. */
export function draftDates(draft: DateDraft, bounds: DateBounds): { from: string; to: string | null } | null {
  if (datesProblem(draft, bounds) !== null) return null;
  return { from: draft.start, to: draft.endChoice === 'ongoing' ? null : draft.endDate };
}


export interface TimelineGap {
  /** Null when the timeline has no plans at all. */
  from: string | null;
  /** Null when nothing covers the dates from `from` on. */
  to: string | null;
}

/** Dates with no plan of their own: between plans, and after the newest plan if it ended before today. */
export function timelineGaps(periods: TariffPeriodDTO[], today: string): Map<number | null, TimelineGap> {
  // A null key means the gap above the newest plan, including an empty timeline.
  const gaps = new Map<number | null, TimelineGap>();
  if (periods.length === 0) return gaps.set(null, { from: null, to: null });
  const newestFirst = [...periods].sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  const newest = newestFirst[0];
  if (newest.effectiveTo !== null && newest.effectiveTo < today) {
    gaps.set(null, { from: addCalendarDays(newest.effectiveTo, 1), to: null });
  }
  for (let i = 0; i + 1 < newestFirst.length; i++) {
    const newer = newestFirst[i];
    const older = newestFirst[i + 1];
    if (older.effectiveTo === null) continue;
    const from = addCalendarDays(older.effectiveTo, 1);
    const to = addCalendarDays(newer.effectiveFrom, -1);
    if (from <= to) gaps.set(newer.periodId, { from, to });
  }
  return gaps;
}
