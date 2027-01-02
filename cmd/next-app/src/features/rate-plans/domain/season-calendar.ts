/** A tariff year always includes February 29, even when the current year does not. */
export const MONTH_MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function dayOfYear366(month: number, day: number): number {
  let offset = 0;
  for (let i = 0; i < month - 1; i++) {
    offset += MONTH_MAX_DAYS[i];
  }
  return offset + day - 1;
}

interface SeasonBounds {
  fromMonth: number;
  fromDay?: number;
  toMonth: number;
  toDay?: number;
}

/** Inclusive dates, including seasons that wrap into the same month next year. */
export function seasonContains(month: number, day: number, season: SeasonBounds): boolean {
  const target = month * 100 + day;
  const start = season.fromMonth * 100 + (season.fromDay ?? 1);
  const end = season.toMonth * 100 + (season.toDay ?? MONTH_MAX_DAYS[season.toMonth - 1]);
  return start <= end ? target >= start && target <= end : target >= start || target <= end;
}

/** Visit in season order so the first reported overlap stays stable across New Year. */
export function* seasonDayIndexes(season: SeasonBounds): Generator<number> {
  const start = dayOfYear366(season.fromMonth, season.fromDay ?? 1);
  const end = dayOfYear366(season.toMonth, season.toDay ?? MONTH_MAX_DAYS[season.toMonth - 1]);
  for (let offset = 0; offset < 366; offset++) {
    const index = (start + offset) % 366;
    yield index;
    if (index === end) return;
  }
}
