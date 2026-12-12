import type { HistoryAccess } from './history-access-contract';

/** What a place that shows the full history does next: load it, reconnect Tesla, or add the rate plan. */
export type FullHistoryAction = 'load' | 'reconnect' | 'rate_plan';

export interface FullHistoryCopy {
  title?: string;
  body?: string;
  /** One quiet line with the progress or the fix; null when the place shows nothing. */
  line: string | null;
  /** One sentence on why the history loads once the site is settled in (settings entry only). */
  reason: string;
  action: FullHistoryAction | null;
}

export const FULL_HISTORY_REASON =
  'PWUsage is free, and loading years of Tesla data has a real cost, so it loads once you’re settled in.';

const monthYear = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const monthDayYear = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });

/** A site-local YYYY-MM-DD as a UTC date, so no timezone shifts the day. */
function plainDate(ymd: string): Date {
  const [year, month, day] = ymd.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function formatMonthYear(ymd: string): string {
  return monthYear.format(plainDate(ymd));
}

function formatMonthDayYear(ymd: string): string {
  return monthDayYear.format(plainDate(ymd));
}

const TESLA_LINE = 'Your full history loads after you reconnect Tesla.';

/**
 * The words for one full-history state. `installed` is the site's install day (site-local
 * YYYY-MM-DD). Every place that shows the history takes its line from here.
 */
export function fullHistoryCopy(access: HistoryAccess, installed: string): FullHistoryCopy {
  const reason = FULL_HISTORY_REASON;
  switch (access.state) {
    case 'available':
      return {
        title: 'Load your full history',
        body: `Bring in your energy history back to ${formatMonthYear(installed)}, so Savings and Payback cover every year. It loads in the background over a few hours.`,
        line: null,
        reason,
        action: 'load',
      };
    case 'loading':
      if (access.blockedBy === 'tesla') return { line: TESLA_LINE, reason, action: 'reconnect' };
      return {
        line: access.loadedBack
          ? `Loading history, back to ${formatMonthYear(access.loadedBack)} so far.`
          : 'Loading history.',
        reason,
        action: null,
      };
    case 'locked':
      if (access.activeDays < access.daysNeeded) {
        return {
          line: `Your full history loads once you’ve used PWUsage on ${access.daysNeeded} days. ${access.activeDays} so far.`,
          reason,
          action: null,
        };
      }
      if (access.availableOn) {
        return { line: `Your full history is available from ${formatMonthDayYear(access.availableOn)}.`, reason, action: null };
      }
      if (access.blockedBy === 'rate_plan') {
        return { line: 'Add your rate plan to load your full history.', reason, action: 'rate_plan' };
      }
      if (access.blockedBy === 'tesla') return { line: TESLA_LINE, reason, action: 'reconnect' };
      return { line: null, reason, action: null };
    case 'covered':
      return { line: null, reason, action: null };
  }
}
