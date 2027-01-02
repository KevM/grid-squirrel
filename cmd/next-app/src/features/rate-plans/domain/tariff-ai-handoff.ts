import { RATE_PLAN_HISTORY_START } from './period-dates';
import type { SiteTariffsTimelineResponse, TariffPeriodDTO, TimePeriodWindowInput } from '@/features/rate-plans/contracts/tariff-contract';
import { addCalendarDays, siteLocalDateString } from '@/lib/calendar-day';
import { type TariffPlanWriteInput } from './tariff-timeline';
import { AI_HANDOFF_SCHEMA, type RatePlanAiHandoffPayload } from '../contracts/ai-handoff';

export function isTimeOfUsePeriod(period: Pick<TariffPeriodDTO, 'seasons'>): boolean {
  for (const season of period.seasons) {
    const allWindows = [...season.weekdayPeriods, ...season.weekendPeriods];
    if (allWindows.length === 0) continue;
    const firstBuy = allWindows[0].buyRate;
    const firstTou = allWindows[0].touName;
    if (allWindows.some(w => Math.abs(w.buyRate - firstBuy) > 1e-6 || w.touName !== firstTou)) {
      return true;
    }
  }
  return false;
}

// Copy only editable fields. Nested database IDs and ownership metadata stay on the site.
function editableWindow(w: TimePeriodWindowInput): TimePeriodWindowInput {
  return {
    touName: w.touName,
    fromHour: w.fromHour,
    fromMinute: w.fromMinute,
    toHour: w.toHour,
    toMinute: w.toMinute,
    buyRate: w.buyRate,
    sellRate: w.sellRate,
  };
}

function editablePeriod(period: TariffPeriodDTO): TariffPlanWriteInput {
  return {
    name: period.name,
    effectiveFrom: period.effectiveFrom,
    effectiveTo: period.effectiveTo,
    seasons: period.seasons.map(s => ({
      name: s.name,
      fromMonth: s.fromMonth,
      ...(s.fromDay !== undefined ? { fromDay: s.fromDay } : {}),
      toMonth: s.toMonth,
      ...(s.toDay !== undefined ? { toDay: s.toDay } : {}),
      weekdayPeriods: s.weekdayPeriods.map(editableWindow),
      weekendPeriods: s.weekendPeriods.map(editableWindow),
    })),
  };
}

function computeUncoveredGaps(
  periods: TariffPeriodDTO[],
  historyStart: string,
  today: string
): Array<{ from: string; to: string }> {
  const gaps: Array<{ from: string; to: string }> = [];
  let cursor = historyStart;

  for (const period of periods) {
    if (period.effectiveFrom > cursor) {
      const gapEnd = addCalendarDays(period.effectiveFrom, -1);
      if (cursor <= gapEnd) {
        gaps.push({ from: cursor, to: gapEnd });
      }
    }
    if (period.effectiveTo === null) {
      return gaps;
    }
    const nextCursor = addCalendarDays(period.effectiveTo, 1);
    if (nextCursor > cursor) {
      cursor = nextCursor;
    }
  }

  if (cursor <= today) {
    gaps.push({ from: cursor, to: today });
  }
  return gaps;
}

export function prepareRatePlanHandoff(
  timeline: SiteTariffsTimelineResponse,
  exportedDate?: string,
  schema: RatePlanAiHandoffPayload['schema'] = AI_HANDOFF_SCHEMA
) {
  const exportedAt = exportedDate ?? siteLocalDateString(new Date(), timeline.timezone || 'UTC');
  const utilityName = timeline.estimates?.utilityName ?? null;
  const countryCode = timeline.rateCountry?.countryCode ?? null;
  const historyStart = timeline.systemCosts?.siteInstalled || RATE_PLAN_HISTORY_START;
  const currency = timeline.currency || 'USD';

  const byStart = (a: TariffPeriodDTO, b: TariffPeriodDTO) => a.effectiveFrom.localeCompare(b.effectiveFrom);
  const actual = [...timeline.periods].sort(byStart);
  const reference = [...timeline.referencePeriods].sort(byStart);
  const payload: RatePlanAiHandoffPayload = {
    schema,
    utilityName,
    countryCode,
    currency,
    timeZone: timeline.timezone,
    historyStart,
    exportedAt,
    notes: [],
    sources: [],
    actualPeriods: actual.map(editablePeriod),
    referencePeriods: reference.map(editablePeriod),
  };

  return {
    payload,
    actualGaps: computeUncoveredGaps(actual, historyStart, exportedAt),
    hasTouActual: actual.some(isTimeOfUsePeriod),
    actualSortedDesc: actual.reverse(),
    referenceSortedDesc: reference.reverse(),
  };
}
