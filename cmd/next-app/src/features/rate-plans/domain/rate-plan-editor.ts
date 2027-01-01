import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/rate-schedule-rules.generated.json';
import type {
  TariffPeriodName,
  TariffSeasonInput,
  TimePeriodWindowInput,
} from '@/features/rate-plans/contracts/tariff-contract';
import { TOU_PERIOD_LABELS } from '@/lib/format-utils';
import { MONTH_MAX_DAYS } from './season-calendar';

/** One stretch of a day's schedule: which rate period runs when. Prices live on the season. */
export interface ScheduleSlotDraft {
  touName: TariffPeriodName;
  /** HH:MM; an end of 00:00 means midnight at the end of the day. */
  from: string;
  to: string;
}

/** Buy and sell prices for one rate period, entered once per season like iOS's Set Prices. */
export interface RateDraft {
  buy: string;
  sell: string;
}

export interface SeasonDraft {
  name: string;
  fromMonth: number;
  /** Day of `fromMonth` the season starts; blank means the 1st. Tesla seasons can start mid-month. */
  fromDay: string;
  toMonth: number;
  /** Day of `toMonth` the season ends, inclusive; blank means the month's last day. */
  toDay: string;
  weekday: ScheduleSlotDraft[];
  weekend: ScheduleSlotDraft[];
  /** Weekends and holidays follow the weekday schedule, as iOS defaults to. */
  weekendSameAsWeekday: boolean;
  rates: Partial<Record<TariffPeriodName, RateDraft>>;
}

export interface ManualPlanDraft {
  name: string;
  seasons: SeasonDraft[];
}

/** Display order for a season's price list, most expensive first as utilities list them. */
const PERIOD_ORDER: TariffPeriodName[] = ['ON_PEAK', 'PARTIAL_PEAK', 'OFF_PEAK', 'SUPER_OFF_PEAK'];

export function allDaySlot(touName: TariffPeriodName = 'OFF_PEAK'): ScheduleSlotDraft {
  return { touName, from: '00:00', to: '00:00' };
}

export function emptySeason(name: string, fromMonth = 1, toMonth = 12): SeasonDraft {
  return {
    name,
    fromMonth,
    fromDay: '',
    toMonth,
    toDay: '',
    weekday: [allDaySlot()],
    weekend: [allDaySlot()],
    weekendSameAsWeekday: true,
    rates: {},
  };
}

export function allDayManualDraft(): ManualPlanDraft {
  return { name: '', seasons: [emptySeason('All Year')] };
}

/** The schedule weekends actually use. */
export function weekendSlots(season: SeasonDraft): ScheduleSlotDraft[] {
  return season.weekendSameAsWeekday ? season.weekday : season.weekend;
}

/** The rate periods a season's schedules use, each priced once. */
export function seasonPeriods(season: SeasonDraft): TariffPeriodName[] {
  const used = new Set([...season.weekday, ...weekendSlots(season)].map(slot => slot.touName));
  return PERIOD_ORDER.filter(name => used.has(name));
}

const pad2 = (n: number) => String(n).padStart(2, '0');

const schedule = embeddedRules<{
  slot(hour: number, minute: number): number;
  duration(start: number, end: number): number;
  split(start: number, end: number): number;
  nextPeriod(current: number, hasPeak: boolean): number;
  rate(value: number, decimals: number): number;
  adding(start: number, end: number, covered: number): number;
  fullDay(): number;
  requestMinute(slot: number, end: boolean): number;
}>(artifact);

// Core uses Tesla's cheapest-first order, independent of the price list display order.
const periodCodes: TariffPeriodName[] = ['SUPER_OFF_PEAK', 'OFF_PEAK', 'PARTIAL_PEAK', 'ON_PEAK'];

function boundary(time: string): number | null {
  const match = /^(\d{2}):(00|30)$/.exec(time);
  if (!match || Number(match[1]) > 23) return null;
  return schedule.slot(Number(match[1]), Number(match[2]));
}

export function addScheduleSlot(slots: ScheduleSlotDraft[]): ScheduleSlotDraft[] {
  if (!slots.length) return [allDaySlot()];
  let longest = -1;
  let length = 0;
  let split = -1;
  slots.forEach((slot, index) => {
    const start = boundary(slot.from);
    const end = boundary(slot.to);
    if (start === null || end === null) return;
    const duration = schedule.duration(start, end);
    if (duration <= length) return;
    longest = index;
    length = duration;
    split = schedule.split(start, end);
  });
  if (split < 0) return slots;
  const target = slots[longest];
  const touName = periodCodes[schedule.nextPeriod(periodCodes.indexOf(target.touName), slots.some(s => s.touName === 'ON_PEAK'))];
  const splitClock = clock(Math.floor(split / 2), (split % 2) * 30);
  const next = [...slots];
  next.splice(longest, 1, { ...target, to: splitClock }, { touName, from: splitClock, to: target.to });
  return next;
}

function clock(hour: number, minute: number): string {
  return `${pad2(hour % 24)}:${pad2(minute)}`;
}

/** Manual plans use half-hour boundaries; like iOS's DayPeriodDraft, a copied 6:07 becomes 6:00. */
const halfHour = (minute: number) => schedule.slot(0, minute) * 30;

function slotFromWindow(w: TimePeriodWindowInput): ScheduleSlotDraft {
  return {
    touName: w.touName,
    from: clock(w.fromHour, halfHour(w.fromMinute)),
    to: clock(w.toHour, halfHour(w.toMinute)),
  };
}

/** True when a plan has boundaries off the half hour, which a copy rounds. */
export function hasMinuteBoundaries(seasons: TariffSeasonInput[]): boolean {
  return seasons.some(season =>
    [...season.weekdayPeriods, ...season.weekendPeriods].some(w => w.fromMinute % 30 !== 0 || w.toMinute % 30 !== 0)
  );
}

const sameSlots = (a: ScheduleSlotDraft[], b: ScheduleSlotDraft[]) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A draft holding an existing plan's schedule and prices. Dates are never copied. Each rate
 * period takes the first price the plan lists for it in that season, as iOS's Set Prices does.
 */
export function manualDraftFromSeasons(name: string, seasons: TariffSeasonInput[]): ManualPlanDraft {
  return {
    name,
    seasons: seasons.map(season => {
      const weekday = season.weekdayPeriods.map(slotFromWindow);
      const weekend = season.weekendPeriods.map(slotFromWindow);
      const rates: Partial<Record<TariffPeriodName, RateDraft>> = {};
      for (const w of [...season.weekdayPeriods, ...season.weekendPeriods]) {
        rates[w.touName] ??= { buy: String(w.buyRate), sell: String(w.sellRate) };
      }
      const same = sameSlots(weekday, weekend);
      return {
        name: season.name,
        fromMonth: season.fromMonth,
        fromDay: season.fromDay !== undefined && season.fromDay !== 1 ? String(season.fromDay) : '',
        toMonth: season.toMonth,
        toDay: season.toDay !== undefined && season.toDay !== MONTH_MAX_DAYS[season.toMonth - 1] ? String(season.toDay) : '',
        weekday,
        weekend: same ? weekday.map(slot => ({ ...slot })) : weekend,
        weekendSameAsWeekday: same,
        rates,
      };
    }),
  };
}

function parseDay(raw: string, month: number): number | null | 'invalid' {
  const trimmed = raw.trim();
  if (trimmed === '') return null;
  const day = Number(trimmed);
  return Number.isInteger(day) && day >= 1 && day <= MONTH_MAX_DAYS[month - 1] ? day : 'invalid';
}

export type ParsedPlan = { ok: true; name: string; seasons: TariffSeasonInput[] } | { ok: false; problem: string };

function parseRate(raw: string): number | null {
  const trimmed = raw.trim();
  if (!/^(?:\d+\.?\d*|\.\d+)$/.test(trimmed)) return null;
  const rate = schedule.rate(Number(trimmed), trimmed.split('.')[1]?.length ?? 0);
  return Number.isFinite(rate) ? rate : null;
}

function parseSlots(
  slots: ScheduleSlotDraft[],
  prices: Map<TariffPeriodName, { buyRate: number; sellRate: number }>,
  where: string
): TimePeriodWindowInput[] | string {
  const parsed: TimePeriodWindowInput[] = [];
  let coverage = 0;
  for (const slot of slots) {
    const start = boundary(slot.from);
    const end = boundary(slot.to);
    if (start === null || end === null) return `Choose start and end times for ${where}, ${TOU_PERIOD_LABELS[slot.touName]}.`;
    coverage = schedule.adding(start, end, coverage);
    const from = schedule.requestMinute(start, false);
    const to = schedule.requestMinute(end, true);
    parsed.push({
      touName: slot.touName,
      fromHour: Math.floor(from / 60),
      fromMinute: from % 60,
      toHour: Math.floor(to / 60),
      toMinute: to % 60,
      ...prices.get(slot.touName)!,
    });
  }
  if (coverage !== schedule.fullDay()) return `Cover all 24 hours for ${where} without gaps or overlaps.`;
  return parsed;
}

/** Validate daily schedules in Core. The server still validates the full plan before saving. */
export function parseManualDraft(draft: ManualPlanDraft): ParsedPlan {
  const name = draft.name.trim();
  if (!name) return { ok: false, problem: 'Enter a name for this rate plan.' };
  if (draft.seasons.length === 0) return { ok: false, problem: 'Add a season.' };
  const seasons: TariffSeasonInput[] = [];
  for (const season of draft.seasons) {
    const seasonName = season.name.trim();
    if (!seasonName) return { ok: false, problem: 'Enter a name for each season.' };
    const fromDay = parseDay(season.fromDay, season.fromMonth);
    if (fromDay === 'invalid') {
      return { ok: false, problem: `Choose a start day from 1 to ${MONTH_MAX_DAYS[season.fromMonth - 1]} for ${seasonName}.` };
    }
    const toDay = parseDay(season.toDay, season.toMonth);
    if (toDay === 'invalid') {
      return { ok: false, problem: `Choose an end day from 1 to ${MONTH_MAX_DAYS[season.toMonth - 1]} for ${seasonName}.` };
    }
    const prices = new Map<TariffPeriodName, { buyRate: number; sellRate: number }>();
    for (const period of seasonPeriods(season)) {
      const label = `${seasonName}, ${TOU_PERIOD_LABELS[period]}`;
      const rate = season.rates[period] ?? { buy: '', sell: '' };
      if (rate.buy.trim() === '') return { ok: false, problem: `Enter the buy price for ${label}.` };
      const buyRate = parseRate(rate.buy);
      if (buyRate === null) return { ok: false, problem: `Enter a buy price from 0 to 10 with up to 5 decimal places for ${label}.` };
      const sellRate = rate.sell.trim() === '' ? 0 : parseRate(rate.sell);
      if (sellRate === null) return { ok: false, problem: `Enter a sell price from 0 to 10 with up to 5 decimal places for ${label}.` };
      prices.set(period, { buyRate, sellRate });
    }
    const weekday = parseSlots(season.weekday, prices, `${seasonName} weekdays`);
    if (typeof weekday === 'string') return { ok: false, problem: weekday };
    const weekend = parseSlots(weekendSlots(season), prices, `${seasonName} weekends`);
    if (typeof weekend === 'string') return { ok: false, problem: weekend };
    seasons.push({
      name: seasonName,
      fromMonth: season.fromMonth,
      ...(fromDay !== null ? { fromDay } : {}),
      toMonth: season.toMonth,
      ...(toDay !== null ? { toDay } : {}),
      weekdayPeriods: weekday,
      weekendPeriods: weekend,
    });
  }
  return { ok: true, name, seasons };
}

export interface FixedComparisonDraft {
  name: string;
  buy: string;
  sell: string;
}

export const FIXED_COMPARISON_DEFAULT_NAME = 'Fixed comparison plan';

/** One flat price for every hour of the year, as iOS's FixedRatePlanDraft sends it. */
export function fixedComparisonSeasons(buyRate: number, sellRate: number): TariffSeasonInput[] {
  const window: TimePeriodWindowInput = {
    touName: 'OFF_PEAK',
    fromHour: 0,
    fromMinute: 0,
    toHour: 24,
    toMinute: 0,
    buyRate,
    sellRate,
  };
  return [{ name: 'All Year', fromMonth: 1, toMonth: 12, weekdayPeriods: [window], weekendPeriods: [{ ...window }] }];
}

export function parseFixedComparisonDraft(draft: FixedComparisonDraft): ParsedPlan {
  const buyRate = parseRate(draft.buy);
  if (buyRate === null) {
    return { ok: false, problem: draft.buy.trim() ? 'Enter a price from 0 to 10 with up to 5 decimal places.' : 'Enter the price per kWh.' };
  }
  const sellRate = draft.sell.trim() === '' ? 0 : parseRate(draft.sell);
  if (sellRate === null) return { ok: false, problem: 'Enter an export credit from 0 to 10 with up to 5 decimal places.' };
  return {
    ok: true,
    name: draft.name.trim() || FIXED_COMPARISON_DEFAULT_NAME,
    seasons: fixedComparisonSeasons(buyRate, sellRate),
  };
}
