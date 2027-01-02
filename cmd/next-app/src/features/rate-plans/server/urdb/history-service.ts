import { withIoDeadline } from '@/lib/io-deadline';
import { siteLocalDateString } from '@/lib/calendar-day';
import { assertSiteContextUsEligible } from '../../domain/rate-plan-eligibility';
import type { FixedInput, ParsedPeriod } from '../../domain/urdb/history-periods';
import { averageSell } from '../../domain/effective-period';
import type { FixedComparisonWrite } from '../fixed-comparisons';
import * as timelineOps from '../timeline-operations';
import { TariffNotFoundError } from '../timeline-operations';
import { monthlyUsage } from './monthly-usage';
import { memoisedApi } from './memoised-api';
import { buildRatePlanHistory, mapWithConcurrency } from './history-candidates';
import { actualSellFallbackAt, expandFollowedHistoryPeriod, expandHistoryPeriod, HistoryPeriodError } from './history-expand';
import { startPendingEstimates } from './start-estimates';

const HISTORY_DEADLINE_MS = 45_000;

export class HistoryConflict extends Error {}

async function loadHistoryContext(siteId: string) {
  const repo = timelineOps;
  const site = await repo.getSiteUtilityContext(siteId);
  if (!site) throw new TariffNotFoundError('Site not found');
  assertSiteContextUsEligible(site);
  const utilityName = site.name;
  if (!utilityName) throw new HistoryConflict('Choose a utility first.');
  const now = new Date();
  const today = siteLocalDateString(now, site.timezone);
  const { window, tesla } = await repo.getRatePlanHistoryInputs(siteId, today);
  if (!window) throw new HistoryConflict('Your rate plan history is already filled.');
  return { repo, site, utilityName, now, today, window, tesla };
}

export async function loadHistoryChoices(siteId: string) {
  const { site, utilityName, today, window, tesla } = await loadHistoryContext(siteId);
  const api = memoisedApi();
  return withIoDeadline(HISTORY_DEADLINE_MS, () => buildRatePlanHistory({
    api, utilityName, timeZone: site.timezone, today, window, tesla,
  }));
}

export async function saveHistoryChoices(siteId: string, userId: string, periods: ParsedPeriod[]) {
  const { repo, site, utilityName, now, today, window, tesla } = await loadHistoryContext(siteId);
  const last = periods.at(-1);
  const open = last?.to === null ? last : null;
  // Tesla stays the source from the trusted start on, so only a site without Tesla versions has an open period.
  if (open && window.fillThrough !== null) throw new HistoryPeriodError('Choose when each rate plan ended.');
  const convert = { medianMonthlyKwh: await monthlyUsage(siteId, site.timezone, now), fallbackSellRate: tesla ? averageSell(tesla) : 0 };
  const api = memoisedApi();
  // The open period's current revision is saved as the plan pick. Its closed revisions are saved like the
  // others: the oldest one reaches back to the owner's start, which the pick's own chain does not.
  const expandCtx = { api, utilityName, timeZone: site.timezone, today, convert };
  const fixedPeriods = periods.filter((period): period is ParsedPeriod & { fixed: FixedInput } => period.fixed !== undefined);
  // One deadline covers both expansions so the worst case stays under maxDuration.
  const { expanded, fixed } = await withIoDeadline(HISTORY_DEADLINE_MS, async () => {
    const expanded = await mapWithConcurrency(periods, 4, period => expandHistoryPeriod(period, expandCtx));
    // Like the estimate refresh, a comparison revision's missing export prices come from the actual plan
    // covering it: the plans saved in this request, then Tesla's.
    const comparisonCtx = { ...expandCtx, sellRateForDate: actualSellFallbackAt(expanded.flat(), convert.fallbackSellRate) };
    const fixed = await mapWithConcurrency(fixedPeriods, 4, async (period): Promise<FixedComparisonWrite> => {
      const { fixed: choice, from, to } = period;
      if ('name' in choice) return { kind: 'manual', from, to, name: choice.name, buyRate: choice.buyRate, sellRate: choice.sellRate };
      // An open choice is followed through the plan's later revisions using the same fixed-revision policy as the estimate refresh.
      const revisions = to === null
        ? await expandFollowedHistoryPeriod({ label: choice.label, from }, comparisonCtx)
        : await expandHistoryPeriod({ label: choice.label, from, to }, comparisonCtx);
      return { kind: 'public', from, to, label: choice.label, revisions };
    });
    return { expanded, fixed };
  });
  const revisions = expanded.flatMap((items, index) => periods[index] === open ? items.filter(item => item.to !== null) : items);
  const timeline = await repo.saveRatePlanHistory(siteId, userId, utilityName, revisions, open?.label ?? null, fixed);
  startPendingEstimates(siteId, timeline);
  return timeline;
}
