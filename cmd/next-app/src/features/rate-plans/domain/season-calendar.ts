/** A tariff year always includes February 29, even when the current year does not. */
export const MONTH_MAX_DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];

export function dayOfYear366(month: number, day: number): number {
  let offset = 0;
  for (let i = 0; i < month - 1; i++) {
    offset += MONTH_MAX_DAYS[i];
  }
  return offset + day - 1;
}
