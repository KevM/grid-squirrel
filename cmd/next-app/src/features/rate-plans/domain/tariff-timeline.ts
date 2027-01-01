import { effectiveDateBounds, remainingPeriods } from './period-dates';
import { MONTH_MAX_DAYS, dayOfYear366 } from './season-calendar';
import type { TariffSelectionChoiceKind, TariffSource } from '@/lib/db-types';
export { compileSeasonsToParsedTariff, decompileTariffToSeasons } from './tariff-schedules';
import type { TariffPeriodName, TariffSeasonInput, TimePeriodWindowInput } from '@/features/rate-plans/contracts/tariff-contract';

/** Start of history for a re-attribution that must reach back before the earliest plan. */
export const REATTRIBUTION_HISTORY_START = '2015-01-01';

export const MAX_EFFECTIVE_PERIODS_PER_SITE = 50;
const VALID_TOU_NAMES = new Set<TariffPeriodName>(['ON_PEAK', 'PARTIAL_PEAK', 'OFF_PEAK', 'SUPER_OFF_PEAK']);
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export interface TariffPlanWriteInput {
  name: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  seasons: TariffSeasonInput[];
}

export interface ExistingSpan {
  id: number;
  tariffId: number;
  source: TariffSource;
  effectiveFrom: string;
  effectiveTo: string | null;
  updatedByUserId: string | null;
  selectionId?: number | null;
  choiceKind?: TariffSelectionChoiceKind;
}

export interface NewSpanRow {
  tariffId: number;
  source: TariffSource;
  effectiveFrom: string;
  effectiveTo: string | null;
  updatedByUserId: string | null;
  selectionId?: number | null;
  choiceKind?: TariffSelectionChoiceKind;
}

export function spanChoiceKind(
  span: Pick<ExistingSpan, 'source' | 'updatedByUserId' | 'choiceKind'>
): TariffSelectionChoiceKind {
  if (span.choiceKind) return span.choiceKind;
  return span.source === 'manual' || span.updatedByUserId !== null ? 'owner' : 'automatic';
}

export function isProtectedSpan(
  span: Pick<ExistingSpan, 'source' | 'updatedByUserId' | 'choiceKind'>
): boolean {
  return spanChoiceKind(span) === 'owner';
}

export interface SpanMutationPlan {
  deleteIds: number[];
  inserts: NewSpanRow[];
}

export class TariffValidationError extends Error {
  readonly status = 400;
}

function assertValidCalendarDate(value: string, field: string): void {
  if (!ISO_DATE_RE.test(value)) throw new TariffValidationError(`Invalid ${field} format (expected YYYY-MM-DD)`);
  const [y, m, d] = value.split('-').map(Number);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== m || check.getUTCDate() !== d) {
    throw new TariffValidationError(`Invalid calendar date for ${field}`);
  }
}

export function validateEffectiveDates(effectiveFrom: string, effectiveTo: string | null, todaySiteLocal: string): void {
  assertValidCalendarDate(effectiveFrom, 'effectiveFrom');
  if (effectiveTo !== null) {
    assertValidCalendarDate(effectiveTo, 'effectiveTo');
    if (effectiveTo < effectiveFrom) {
      throw new TariffValidationError('effectiveTo must be on or after effectiveFrom');
    }
  }
  const { min, maxStart } = effectiveDateBounds(todaySiteLocal);
  if (effectiveFrom < min || effectiveFrom > maxStart) {
    throw new TariffValidationError('effectiveFrom is outside allowed date bounds');
  }
}

function checkRate(value: number, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10) {
    throw new TariffValidationError(`${label} must be between 0 and 10`);
  }
  const rounded = Math.round(value * 100_000) / 100_000;
  if (Math.abs(value - rounded) > 1e-9) {
    throw new TariffValidationError(`${label} supports at most 5 decimal places`);
  }
  return rounded;
}

function slotIndex(hour: number, minute: number, allow24 = false, allowMinuteResolution = false): number {
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) {
    throw new TariffValidationError('Period boundaries must use integer hours and minutes');
  }
  if (!allowMinuteResolution && minute !== 0 && minute !== 30) {
    throw new TariffValidationError('Period boundaries must use 30-minute increments');
  }
  if (minute < 0 || minute > 59) {
    throw new TariffValidationError('Minute out of range (0..59)');
  }
  if (hour === 24 && minute === 0 && allow24) {
    return allowMinuteResolution ? 1440 : 48;
  }
  if (hour < 0 || hour > 23) throw new TariffValidationError('Hour out of range (0..23)');
  return allowMinuteResolution ? hour * 60 + minute : hour * 2 + (minute === 30 ? 1 : 0);
}

function validateDaySlots(
  periods: TimePeriodWindowInput[],
  label: string,
  allowMinuteResolution = false
): TimePeriodWindowInput[] {
  if (!Array.isArray(periods) || periods.length === 0 || periods.length > 48) {
    throw new TariffValidationError(`${label} must contain 1–48 periods covering 24 hours`);
  }
  const totalSlots = allowMinuteResolution ? 1440 : 48;
  const seen = new Array<boolean>(totalSlots).fill(false);
  const normalized: TimePeriodWindowInput[] = periods.map(p => {
    if (!VALID_TOU_NAMES.has(p.touName)) {
      throw new TariffValidationError(`Invalid period name: ${p.touName}`);
    }
    const startSlot = slotIndex(p.fromHour, p.fromMinute, false, allowMinuteResolution);
    const endSlot = slotIndex(p.toHour, p.toMinute, true, allowMinuteResolution);
    const isSingleAllDay = periods.length === 1 && startSlot === 0 && (endSlot === totalSlots || endSlot === 0);
    if (startSlot === endSlot && !isSingleAllDay) {
      throw new TariffValidationError(`${label} contains a zero-length period`);
    }
    const span = isSingleAllDay
      ? totalSlots
      : (endSlot > startSlot ? endSlot - startSlot : (totalSlots - startSlot) + endSlot);
    for (let offset = 0; offset < span; offset++) {
      const idx = (startSlot + offset) % totalSlots;
      if (seen[idx]) {
        throw new TariffValidationError(`${label} contains overlapping rate periods`);
      }
      seen[idx] = true;
    }
    return {
      touName: p.touName,
      fromHour: p.fromHour,
      fromMinute: p.fromMinute,
      toHour: isSingleAllDay ? 24 : p.toHour,
      toMinute: isSingleAllDay ? 0 : p.toMinute,
      buyRate: checkRate(p.buyRate, 'buyRate'),
      sellRate: checkRate(p.sellRate, 'sellRate'),
    };
  });
  if (seen.some(v => !v)) {
    throw new TariffValidationError(`${label} must cover all 24 hours without gaps`);
  }
  return normalized;
}

export const MAX_PLAN_NAME_LENGTH = 64;

export interface ValidateTariffPlanOptions {
  allowMinuteResolution?: boolean;
}

export function validateTariffPlanInput(
  input: TariffPlanWriteInput,
  todaySiteLocal: string,
  options?: ValidateTariffPlanOptions
): TariffPlanWriteInput {
  const allowMinuteResolution = options?.allowMinuteResolution ?? false;
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length > MAX_PLAN_NAME_LENGTH) {
    throw new TariffValidationError('Rate plan name must be 1–64 characters');
  }
  validateEffectiveDates(input.effectiveFrom, input.effectiveTo, todaySiteLocal);
  if (!Array.isArray(input.seasons) || input.seasons.length < 1 || input.seasons.length > 6) {
    throw new TariffValidationError('Rate plan must include 1–6 seasons');
  }
  const dayOwners = new Array<boolean>(366).fill(false);
  const seasons: TariffSeasonInput[] = input.seasons.map(season => {
    const seasonName = typeof season.name === 'string' ? season.name.trim() : '';
    if (!seasonName || seasonName.length > 64) {
      throw new TariffValidationError('Each season must have a 1–64 character name');
    }
    if (!Number.isInteger(season.fromMonth) || season.fromMonth < 1 || season.fromMonth > 12
      || !Number.isInteger(season.toMonth) || season.toMonth < 1 || season.toMonth > 12) {
      throw new TariffValidationError('Season months must be integers in 1..12');
    }
    if (season.fromDay !== undefined && (!Number.isInteger(season.fromDay) || season.fromDay < 1 || season.fromDay > MONTH_MAX_DAYS[season.fromMonth - 1])) {
      throw new TariffValidationError('Season fromDay must be a valid day of the start month');
    }
    if (season.toDay !== undefined && (!Number.isInteger(season.toDay) || season.toDay < 1 || season.toDay > MONTH_MAX_DAYS[season.toMonth - 1])) {
      throw new TariffValidationError('Season toDay must be a valid day of the end month');
    }
    const startDoy = dayOfYear366(season.fromMonth, season.fromDay ?? 1);
    const endDoy = dayOfYear366(season.toMonth, season.toDay ?? MONTH_MAX_DAYS[season.toMonth - 1]);
    let d = startDoy;
    for (let guard = 0; guard < 366; guard++) {
      if (dayOwners[d]) {
        throw new TariffValidationError('Seasons must cover all 12 months without overlap');
      }
      dayOwners[d] = true;
      if (d === endDoy) break;
      d = (d + 1) % 366;
    }
    return {
      name: seasonName,
      fromMonth: season.fromMonth,
      ...(season.fromDay !== undefined ? { fromDay: season.fromDay } : {}),
      toMonth: season.toMonth,
      ...(season.toDay !== undefined ? { toDay: season.toDay } : {}),
      weekdayPeriods: validateDaySlots(season.weekdayPeriods, `${seasonName} weekday schedule`, allowMinuteResolution),
      weekendPeriods: validateDaySlots(season.weekendPeriods, `${seasonName} weekend schedule`, allowMinuteResolution),
    };
  });
  if (dayOwners.some(v => !v)) {
    throw new TariffValidationError('Seasons must cover all 12 months without gaps');
  }
  return { name, effectiveFrom: input.effectiveFrom, effectiveTo: input.effectiveTo, seasons };
}

export function computeSpanMutations(
  existing: ExistingSpan[],
  incoming: NewSpanRow
): SpanMutationPlan {
  const deleteIds: number[] = [];
  const fragments: NewSpanRow[] = [];

  for (const span of existing) {
    const remaining = remainingPeriods(span, incoming);
    if (!remaining) continue;
    deleteIds.push(span.id);
    const provenance = {
      ...(span.selectionId !== undefined ? { selectionId: span.selectionId } : {}),
      ...(span.choiceKind !== undefined ? { choiceKind: span.choiceKind } : {}),
    };
    for (const dates of remaining) {
      fragments.push({
        tariffId: span.tariffId,
        source: span.source,
        ...dates,
        updatedByUserId: span.updatedByUserId,
        ...provenance,
      });
    }
  }

  return { deleteIds, inserts: [...fragments, incoming] };
}
