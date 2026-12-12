/**
 * The full-history access state the apps read (GET activity / the web page). Mirrored in Swift
 * (cmd/ios-app) by the same names and values; change both sides together.
 */

/** Active days (days with samples) before the offer can show. */
export const FULL_HISTORY_DAYS_NEEDED = 7;
/** The first active day must be at least this many days ago. */
export const FULL_HISTORY_SETTLE_DAYS = 14;
/** How far back the free fill (POST /days) reaches before opting in. */
export const FULL_HISTORY_FREE_FILL_DAYS = 365;

export type HistoryAccessState = 'covered' | 'locked' | 'available' | 'loading';
export type HistoryAccessBlocker = 'rate_plan' | 'tesla' | 'no_data';

export interface HistoryAccess {
  state: HistoryAccessState;
  activeDays: number;
  daysNeeded: number;
  /** Site-local YYYY-MM-DD; only when locked by the 14-day rule alone. */
  availableOn: string | null;
  /** Never on covered. */
  blockedBy: HistoryAccessBlocker | null;
  /** Site-local YYYY-MM-DD. */
  historyStart: string;
  /** Oldest stored non-empty day, site-local YYYY-MM-DD. */
  loadedBack: string | null;
  /** Fraction 0 to 0.99 of the walk done (rounded to 2 decimals); only on loading, null without a started walk. */
  progress: number | null;
  /** ISO time the walk finished; only on covered when the walk finished, else null. */
  completedAt: string | null;
}

export interface HistoryAccessBody {
  version: 1;
  access: HistoryAccess | null;
}
