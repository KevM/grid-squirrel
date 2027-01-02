import { spanContainsDate } from './period-dates';
import type { ParsedTariff } from '@/lib/importer/tariff-parser';
import type { Tariff } from '@/lib/db-types';

export interface EffectivePeriodPick {
  periodId: number;
  tariffId: number;
  effectiveFrom: string;
  effectiveTo: string | null;
}

/**
 * The billing plan for a site-local date: the period covering it (latest start wins), else, in a
 * gap, the period that ended most recently, else, before every plan, the earliest. Used by
 * `resolveTariffForDate` and `resolveTariffsForDates`; `effectiveTariffIdSql` is the same policy in SQL.
 */
export function pickActivePeriodForDate<T extends Omit<EffectivePeriodPick, 'tariffId'>>(
  periods: readonly T[], date: string
): T | undefined {
  let covering: T | undefined;
  let prior: T | undefined;
  let earliest: T | undefined;
  for (const p of periods) {
    if (spanContainsDate(p.effectiveFrom, p.effectiveTo, date)) {
      if (!covering || p.effectiveFrom > covering.effectiveFrom
        || (p.effectiveFrom === covering.effectiveFrom && p.periodId > covering.periodId)) covering = p;
    }
    if (p.effectiveTo !== null && p.effectiveTo < date) {
      if (!prior || p.effectiveTo > (prior.effectiveTo as string)
        || (p.effectiveTo === prior.effectiveTo && p.periodId > prior.periodId)) prior = p;
    }
    if (!earliest || p.effectiveFrom < earliest.effectiveFrom
      || (p.effectiveFrom === earliest.effectiveFrom && p.periodId < earliest.periodId)) earliest = p;
  }
  return covering ?? prior ?? earliest;
}

export function pickTariffIdForDate(periods: readonly EffectivePeriodPick[], date: string): number | undefined {
  return pickActivePeriodForDate(periods, date)?.tariffId;
}

export function actualSellRateForDate(
  periods: readonly EffectivePeriodPick[],
  sellRates: ReadonlyMap<number, number>,
  date: string
): number | null {
  const period = pickActivePeriodForDate(periods, date);
  return period ? sellRates.get(period.tariffId) ?? null : null;
}

export function averageSell(tariff: Pick<Tariff, 'seasons'> | ParsedTariff | undefined): number {
  const rates = tariff?.seasons?.flatMap(
    season => season.schedules?.map(schedule => schedule.sell_rate ?? season.sell_rate) ?? [season.sell_rate]
  ) ?? [];
  return rates.length ? rates.reduce((total, rate) => total + rate, 0) / rates.length : 0;
}
