import { maxEnd, minDate } from './period-dates';

export interface HistoryRange { fromDate: string; toDate: string | null }

/** A null end includes all later history. A null range means nothing has changed yet. */
export function includeHistory(range: HistoryRange | null, from: string, to: string | null): HistoryRange {
  return range
    ? { fromDate: minDate(range.fromDate, from), toDate: maxEnd(range.toDate, to) }
    : { fromDate: from, toDate: to };
}

type Change = { from: string; to: string | null };

export function affectedHistory(changes: readonly Change[], initial: HistoryRange): HistoryRange;
export function affectedHistory(changes: readonly Change[], initial?: HistoryRange | null): HistoryRange | null;
export function affectedHistory(changes: readonly Change[], initial: HistoryRange | null = null) {
  return changes.reduce<HistoryRange | null>((range, change) =>
    includeHistory(range, change.from, change.to), initial);
}
