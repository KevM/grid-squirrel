import { MONTH_MAX_DAYS } from './season-calendar';
import type { Tariff, TariffSchedule } from '@/lib/db-types';
import type { ParsedSchedule, ParsedSeason, ParsedTariff } from '@/lib/importer/tariff-parser';
import { matchesScheduleForDay, sortSchedulesBySpecificity } from '@/lib/schedule';
import type { TariffPeriodName, TariffSeasonInput, TimePeriodWindowInput } from '@/features/rate-plans/contracts/tariff-contract';

function toParsedSchedules(windows: TimePeriodWindowInput[], fromDow: number, toDow: number): ParsedSchedule[] {
  const out: ParsedSchedule[] = [];
  for (const w of windows) {
    const startMin = w.fromHour * 60 + w.fromMinute;
    const endMin = w.toHour * 60 + w.toMinute;
    const schedule = {
      name: w.touName, buy_rate: w.buyRate, sell_rate: w.sellRate,
      from_day_of_week: fromDow, to_day_of_week: toDow,
      from_hour: w.fromHour, from_minute: w.fromMinute, to_hour: w.toHour, to_minute: w.toMinute,
    };
    if (endMin > startMin) {
      out.push(schedule);
    } else {
      // Persist a midnight crossing as two non-wrapping windows, omitting an empty second half.
      out.push({ ...schedule, to_hour: 24, to_minute: 0 });
      if (endMin > 0) out.push({ ...schedule, from_hour: 0, from_minute: 0 });
    }
  }
  return out;
}

export function compileSeasonsToParsedTariff(name: string, seasons: TariffSeasonInput[]): ParsedTariff {
  const parsedSeasons: ParsedSeason[] = seasons.map(season => {
    const allWindows = [...season.weekdayPeriods, ...season.weekendPeriods];
    const minBuy = Math.min(...allWindows.map(w => w.buyRate));
    const minSell = Math.min(...allWindows.map(w => w.sellRate));
    const schedules: ParsedSchedule[] = [
      ...toParsedSchedules(season.weekdayPeriods, 0, 4),
      ...toParsedSchedules(season.weekendPeriods, 5, 6),
    ];
    return {
      name: season.name,
      from_month: season.fromMonth,
      from_day: season.fromDay ?? 1,
      to_month: season.toMonth,
      to_day: season.toDay ?? MONTH_MAX_DAYS[season.toMonth - 1],
      buy_rate: minBuy,
      sell_rate: minSell,
      schedules,
    };
  });
  return { name, seasons: parsedSeasons };
}

/** Tesla period labels vary ("Peak", "Off-Peak", "Mid-Peak"…); map recognised ones to the four known names. */
function normalizeTouName(raw: string | null | undefined): TariffPeriodName {
  switch (raw?.toUpperCase().replace(/[^A-Z]/g, '')) {
    case 'PEAK':
    case 'ONPEAK':
      return 'ON_PEAK';
    case 'PARTIALPEAK':
    case 'MIDPEAK':
    case 'SHOULDER':
      return 'PARTIAL_PEAK';
    case 'SUPEROFFPEAK':
      return 'SUPER_OFF_PEAK';
    default:
      return 'OFF_PEAK';
  }
}

function scheduleBoundaries(sortedSchedules: TariffSchedule[]) {
  const points = new Set<number>([0]);
  for (const sch of sortedSchedules) {
    if (sch.from_hour !== null && sch.from_hour !== undefined) points.add((sch.from_hour * 60 + (sch.from_minute ?? 0)) % 1440);
    if (sch.to_hour !== null && sch.to_hour !== undefined) points.add((sch.to_hour * 60 + (sch.to_minute ?? 0)) % 1440);
  }
  return [...points].sort((x, y) => x - y);
}

/**
 * Windows for one representative day. Boundaries are kept exact (a Tesla schedule can switch at
 * 06:07), so the result agrees with `Schedule` to the minute; the day is evaluated only at the
 * minutes where some schedule starts or ends.
 */
function resolveDayWindows(
  sortedSchedules: TariffSchedule[],
  jsWeekday: number,
  fallbackBuy: number,
  fallbackSell: number,
  starts: number[],
): TimePeriodWindowInput[] {
  const windows: TimePeriodWindowInput[] = [];
  starts.forEach((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : 1440;
    const match = sortedSchedules.find(sch => matchesScheduleForDay(jsWeekday, Math.floor(start / 60), start % 60, sch));
    const touName = normalizeTouName(match?.name);
    const rawName = match?.name?.trim() || undefined;
    const cur = {
      touName,
      ...(rawName && rawName !== touName ? { periodKey: rawName } : {}),
      buyRate: match?.buy_rate ?? fallbackBuy,
      sellRate: match?.sell_rate ?? fallbackSell,
    };
    const prev = windows[windows.length - 1];
    if (
      prev
      && prev.touName === cur.touName
      && prev.periodKey === cur.periodKey
      && prev.buyRate === cur.buyRate
      && prev.sellRate === cur.sellRate
    ) {
      prev.toHour = Math.floor(end / 60);
      prev.toMinute = end % 60;
    } else {
      windows.push({
        ...cur,
        fromHour: Math.floor(start / 60),
        fromMinute: start % 60,
        toHour: Math.floor(end / 60),
        toMinute: end % 60,
      });
    }
  });
  return windows;
}

export function decompileTariffToSeasons(tariff: Tariff): TariffSeasonInput[] {
  const same = (a: TimePeriodWindowInput[], b: TimePeriodWindowInput[]) => JSON.stringify(a) === JSON.stringify(b);
  return (tariff.seasons ?? []).map(season => {
    const sorted = sortSchedulesBySpecificity(season.schedules ?? []);
    const starts = scheduleBoundaries(sorted);
    const day = (jsWeekday: number) => resolveDayWindows(sorted, jsWeekday, season.buy_rate, season.sell_rate, starts);
    // Canonical Monday (JS 1 -> Tesla 0) and Saturday (JS 6 -> Tesla 5) resolve layered Tesla rules into clean windows.
    const weekdayPeriods = day(1);
    const weekendPeriods = day(6);
    const allDays = [day(0), weekdayPeriods, day(2), day(3), day(4), day(5), weekendPeriods];
    const hasDaySpecific = [2, 3, 4, 5].some(d => !same(allDays[d], weekdayPeriods))
      || !same(allDays[0], weekendPeriods);
    return {
      name: season.name || 'Season',
      fromMonth: season.from_month,
      toMonth: season.to_month,
      fromDay: season.from_day,
      toDay: season.to_day,
      weekdayPeriods,
      weekendPeriods,
      ...(hasDaySpecific ? { dailyPeriods: allDays } : {}),
    };
  });
}

export function projectTariffSchedule(tariff: Tariff) {
  const seasons = decompileTariffToSeasons(tariff);
  return { seasons, daySpecific: seasons.some(season => season.dailyPeriods !== undefined) };
}
