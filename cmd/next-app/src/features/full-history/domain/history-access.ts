import { Temporal } from '@js-temporal/polyfill';
import {
  FULL_HISTORY_DAYS_NEEDED,
  FULL_HISTORY_SETTLE_DAYS,
  type HistoryAccess,
  type HistoryAccessBlocker,
} from '../contracts/history-access-contract';

export interface HistoryAccessInput {
  /** Site-local today, YYYY-MM-DD. */
  today: string;
  historyStart: string;
  loadedBack: string | null;
  activeDays: number;
  firstActiveOn: string | null;
  optedIn: boolean;
  walkStarted: boolean;
  walkFinished: boolean;
  /** The walk's started_from (site-local YYYY-MM-DD), null before the walk starts. */
  walkStartedFrom: string | null;
  /** The walk's checked_from (site-local YYYY-MM-DD): every day from it up to walkStartedFrom is checked. */
  walkCheckedFrom: string | null;
  /** ISO time the walk finished, null while it runs. */
  walkFinishedAt: string | null;
  blockedBy: HistoryAccessBlocker | null;
}

/**
 * The share of the walk done, 0 to 0.99 with two decimals: the days from the checked-from day up to the
 * started-from day, over the days from the history start to the started-from day. Null when either day
 * is missing or there is nothing to walk.
 */
export function historyWalkProgress(input: Pick<HistoryAccessInput, 'historyStart' | 'walkStartedFrom' | 'walkCheckedFrom'>): number | null {
  const { historyStart, walkStartedFrom, walkCheckedFrom } = input;
  if (walkStartedFrom === null || walkCheckedFrom === null) return null;
  const started = Temporal.PlainDate.from(walkStartedFrom);
  const total = started.since(Temporal.PlainDate.from(historyStart), { largestUnit: 'days' }).days;
  if (total <= 0) return null;
  const done = started.since(Temporal.PlainDate.from(walkCheckedFrom), { largestUnit: 'days' }).days;
  const fraction = Math.min(Math.max(done / total, 0), 0.99);
  return Math.round(fraction * 100) / 100;
}

/** Pure rules for the access state. Order: covered, loading, then locked or available. */
export function resolveHistoryAccess(input: HistoryAccessInput): HistoryAccess {
  const { today, historyStart, loadedBack, activeDays, firstActiveOn, optedIn, walkStarted, walkFinished, walkFinishedAt, blockedBy } = input;
  const base = { activeDays, daysNeeded: FULL_HISTORY_DAYS_NEEDED, historyStart, loadedBack, progress: null, completedAt: null };

  const reachesStart = loadedBack !== null && Temporal.PlainDate.compare(loadedBack, historyStart) <= 0;
  if (walkFinished || reachesStart) {
    return { ...base, state: 'covered', availableOn: null, blockedBy: null, completedAt: walkFinished ? walkFinishedAt : null };
  }
  if (optedIn || walkStarted) {
    return { ...base, state: 'loading', availableOn: null, blockedBy, progress: historyWalkProgress(input) };
  }

  const daysMet = activeDays >= FULL_HISTORY_DAYS_NEEDED;
  const settleCutoff = Temporal.PlainDate.from(today).subtract({ days: FULL_HISTORY_SETTLE_DAYS });
  const settled = firstActiveOn !== null && Temporal.PlainDate.compare(firstActiveOn, settleCutoff) <= 0;
  if (!daysMet || !settled) {
    // The 14-day rule is what's missing once the days are met: give the date it lifts, whatever the blocker.
    // blockedBy is reported only once the site qualifies, so an unqualified site never names a fix.
    const availableOn = daysMet && firstActiveOn !== null
      ? Temporal.PlainDate.from(firstActiveOn).add({ days: FULL_HISTORY_SETTLE_DAYS }).toString()
      : null;
    return { ...base, state: 'locked', availableOn, blockedBy: null };
  }
  if (blockedBy !== null) return { ...base, state: 'locked', availableOn: null, blockedBy };
  return { ...base, state: 'available', availableOn: null, blockedBy: null };
}
