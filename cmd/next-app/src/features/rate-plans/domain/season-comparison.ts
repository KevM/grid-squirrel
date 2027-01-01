import type {
  TariffAlignedSeasonComparison,
  TariffAlignedTimeRow,
  TariffComparisonSlotRate,
  TariffSeasonInput,
  TimePeriodWindowInput,
} from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays, diffDaysYmd } from '@/lib/calendar-day';
import { MONTH_MAX_DAYS } from './season-calendar';
import { roundRate } from './rate-precision';

const RATE_EPSILON = 1e-9;
/** 366-day canonical leap year (Jan 1 .. Dec 31 including Feb 29) for full-year season alignment. */
const CANONICAL_YEAR_DAYS: ReadonlyArray<{ month: number; day: number }> = (() => {
  const days: Array<{ month: number; day: number }> = [];
  for (let month = 1; month <= 12; month++) {
    const maxDay = MONTH_MAX_DAYS[month - 1];
    for (let day = 1; day <= maxDay; day++) {
      days.push({ month, day });
    }
  }
  return days;
})();

function parseMonthDay(isoDate: string): { month: number; day: number } {
  const [, m, d] = isoDate.split('-').map(Number);
  return { month: m, day: d };
}

function seasonMatchesMonthDay(month: number, day: number, season: TariffSeasonInput): boolean {
  const fromDay = season.fromDay ?? 1;
  const toDay = season.toDay ?? MONTH_MAX_DAYS[season.toMonth - 1];
  const target = month * 100 + day;
  const start = season.fromMonth * 100 + fromDay;
  const end = season.toMonth * 100 + toDay;
  if (start <= end) {
    return target >= start && target <= end;
  }
  return target >= start || target <= end;
}

function findMatchingSeasonIndex(seasons: TariffSeasonInput[] | null, month: number, day: number): number {
  if (!seasons || seasons.length === 0) return -1;
  return seasons.findIndex(season => seasonMatchesMonthDay(month, day, season));
}

function windowMatchesMinute(window: TimePeriodWindowInput, minute: number): boolean {
  const start = window.fromHour * 60 + window.fromMinute;
  const rawEnd = window.toHour * 60 + window.toMinute;
  if (start === 0 && (rawEnd === 1440 || rawEnd === 0)) {
    return true;
  }
  const end = rawEnd === 1440 ? 1440 : rawEnd % 1440;
  if (start < end) {
    return minute >= start && minute < end;
  }
  return minute >= start || minute < end;
}

function slotRateAtMinute(periods: TimePeriodWindowInput[] | null, minute: number): TariffComparisonSlotRate | null {
  if (!periods || periods.length === 0) return null;
  const match = periods.find(window => windowMatchesMinute(window, minute));
  if (!match) return null;
  return {
    touName: match.touName,
    buyRate: roundRate(match.buyRate),
    sellRate: roundRate(match.sellRate),
  };
}

function sameSlotRate(a: TariffComparisonSlotRate | null, b: TariffComparisonSlotRate | null): boolean {
  if (a === b) return true;
  if (a === null || b === null) return false;
  return (
    a.touName === b.touName &&
    Math.abs(a.buyRate - b.buyRate) <= RATE_EPSILON &&
    Math.abs(a.sellRate - b.sellRate) <= RATE_EPSILON
  );
}

function alignDayScheduleRows(
  beforePeriods: TimePeriodWindowInput[] | null,
  afterPeriods: TimePeriodWindowInput[] | null
): TariffAlignedTimeRow[] {
  if ((!beforePeriods || beforePeriods.length === 0) && (!afterPeriods || afterPeriods.length === 0)) {
    return [];
  }

  const boundarySet = new Set<number>([0, 1440]);
  for (const list of [beforePeriods, afterPeriods]) {
    if (!list) continue;
    for (const w of list) {
      const start = (w.fromHour * 60 + w.fromMinute) % 1440;
      const rawEnd = w.toHour * 60 + w.toMinute;
      const end = rawEnd === 1440 ? 1440 : rawEnd % 1440;
      boundarySet.add(start);
      boundarySet.add(end);
    }
  }

  const points = [...boundarySet].sort((a, b) => a - b);
  const rows: TariffAlignedTimeRow[] = [];

  for (let i = 0; i < points.length - 1; i++) {
    const start = points[i];
    const end = points[i + 1];
    if (start >= end) continue;

    const before = slotRateAtMinute(beforePeriods, start);
    const after = slotRateAtMinute(afterPeriods, start);

    const prev = rows[rows.length - 1];
    if (prev && sameSlotRate(prev.before, before) && sameSlotRate(prev.after, after)) {
      prev.toHour = Math.floor(end / 60);
      prev.toMinute = end % 60;
      continue;
    }

    const buyRateDelta = before !== null && after !== null ? roundRate(after.buyRate - before.buyRate) : null;
    const sellRateDelta = before !== null && after !== null ? roundRate(after.sellRate - before.sellRate) : null;
    const buyRateChanged =
      before === null || after === null
        ? before !== after
        : Math.abs(after.buyRate - before.buyRate) > RATE_EPSILON;
    const sellRateChanged =
      before === null || after === null
        ? before !== after
        : Math.abs(after.sellRate - before.sellRate) > RATE_EPSILON;
    const periodNameChanged = before !== null && after !== null && before.touName !== after.touName;

    rows.push({
      fromHour: Math.floor(start / 60),
      fromMinute: start % 60,
      toHour: Math.floor(end / 60),
      toMinute: end % 60,
      before,
      after,
      buyRateDelta,
      sellRateDelta,
      buyRateChanged,
      sellRateChanged,
      rateChanged: buyRateChanged || sellRateChanged,
      periodNameChanged,
    });
  }

  return rows;
}

interface SeasonSliceRun {
  fromMonth: number;
  fromDay: number;
  toMonth: number;
  toDay: number;
  beforeIdx: number;
  afterIdx: number;
}

function buildSeasonSliceRuns(
  beforeSeasons: TariffSeasonInput[] | null,
  afterSeasons: TariffSeasonInput[] | null,
  dateRange?: { effectiveFrom: string; effectiveTo: string | null }
): SeasonSliceRun[] {
  const useFullYear =
    !dateRange ||
    dateRange.effectiveTo === null ||
    diffDaysYmd(dateRange.effectiveFrom, dateRange.effectiveTo) >= 364;

  const runs: SeasonSliceRun[] = [];

  function appendDay(month: number, day: number) {
    const beforeIdx = findMatchingSeasonIndex(beforeSeasons, month, day);
    const afterIdx = findMatchingSeasonIndex(afterSeasons, month, day);
    const prev = runs.at(-1);
    if (prev && prev.beforeIdx === beforeIdx && prev.afterIdx === afterIdx) {
      prev.toMonth = month;
      prev.toDay = day;
    } else {
      runs.push({ fromMonth: month, fromDay: day, toMonth: month, toDay: day, beforeIdx, afterIdx });
    }
  }

  if (useFullYear) {
    for (const { month, day } of CANONICAL_YEAR_DAYS) appendDay(month, day);
    if (
      runs.length > 1 &&
      runs[0].beforeIdx === runs[runs.length - 1].beforeIdx &&
      runs[0].afterIdx === runs[runs.length - 1].afterIdx
    ) {
      const wrappedHead = runs.shift();
      if (wrappedHead) {
        const last = runs[runs.length - 1];
        last.toMonth = wrappedHead.toMonth;
        last.toDay = wrappedHead.toDay;
      }
    }
    return runs;
  }

  let cursor = dateRange.effectiveFrom;
  const limit = dateRange.effectiveTo as string;
  while (cursor <= limit) {
    const { month, day } = parseMonthDay(cursor);
    appendDay(month, day);
    cursor = addCalendarDays(cursor, 1);
  }

  return runs;
}

/**
 * Aligns two plans' seasonal schedules across calendar season boundaries and minute-level
 * weekday/weekend time boundaries. When `dateRange` is shorter than a full year, only
 * seasons occurring during `[effectiveFrom, effectiveTo]` are included.
 */
export function compareTariffSeasons(
  beforeSeasons: TariffSeasonInput[] | null,
  afterSeasons: TariffSeasonInput[] | null,
  dateRange?: { effectiveFrom: string; effectiveTo: string | null }
): TariffAlignedSeasonComparison[] {
  if ((!beforeSeasons || beforeSeasons.length === 0) && (!afterSeasons || afterSeasons.length === 0)) {
    return [];
  }

  const runs = buildSeasonSliceRuns(beforeSeasons, afterSeasons, dateRange);
  return runs.map(run => {
    const beforeSeason = run.beforeIdx >= 0 && beforeSeasons ? beforeSeasons[run.beforeIdx] : null;
    const afterSeason = run.afterIdx >= 0 && afterSeasons ? afterSeasons[run.afterIdx] : null;
    const weekdayRows = alignDayScheduleRows(
      beforeSeason ? beforeSeason.weekdayPeriods : null,
      afterSeason ? afterSeason.weekdayPeriods : null
    );
    const weekendRows = alignDayScheduleRows(
      beforeSeason ? beforeSeason.weekendPeriods : null,
      afterSeason ? afterSeason.weekendPeriods : null
    );
    const allRows = [...weekdayRows, ...weekendRows];
    const hasBuyRateChanges = allRows.some(row => row.buyRateChanged);
    const hasSellRateChanges = allRows.some(row => row.sellRateChanged);
    const hasPeriodNameChanges = allRows.some(row => row.periodNameChanged);

    return {
      fromMonth: run.fromMonth,
      fromDay: run.fromDay,
      toMonth: run.toMonth,
      toDay: run.toDay,
      beforeSeasonName: beforeSeason?.name ?? null,
      afterSeasonName: afterSeason?.name ?? null,
      weekdayRows,
      weekendRows,
      hasBuyRateChanges,
      hasSellRateChanges,
      hasRateChanges: hasBuyRateChanges || hasSellRateChanges,
      hasPeriodNameChanges,
    };
  });
}
