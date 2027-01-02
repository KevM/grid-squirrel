import { type PreparedPublicSelection } from './selection-candidates';
import type { PublicUtilityPlanDTO, PublicUtilityPlansResponse, TariffSelectionRequest } from '../contracts/tariff-contract';
import { TariffValidationError } from '@/features/rate-plans/domain/tariff-timeline';
import type * as timelineOps from './timeline-operations';
import { type SiteUtilityContextResult, UtilityChangedError } from './timeline-operations';
import { isFixedRate } from '@/features/rate-plans/domain/urdb/convert';
import { followedFixedRevisions, ownerPlanMatchesUtility, referenceDesiredSpans } from './urdb/revisions';
import { type UrdbApi } from './urdb/memoised-api';
import {
  assertSiteCurrencySupportsPublicPlans,
  assertUrdbRateCurrencyCompatible,
  convertUrdbRateWithProvenance,
} from './public-rate-conversion';
import { expandHistoryPeriod, HistoryPeriodError } from '@/features/rate-plans/server/urdb/history-expand';
import { urdbStartDate } from '@/features/rate-plans/domain/urdb/match';
import { assertUsRatePlanEligibility, type RatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import type { UrdbRate } from '@/lib/urdb/types';
import { normalizeUtilityName } from '@/lib/urdb/utility-lookup';

interface PublicPlanContext {
  siteId: string;
  site: SiteUtilityContextResult;
  eligibility: RatePlanEligibility;
  timezone: string;
  siteCurrency: string;
  today: string;
  now: Date;
  urdb: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>;
  monthlyUsage: (siteId: string, timezone: string, now: Date) => Promise<number | null>;
}

function requireUtility({ site, eligibility, siteCurrency }: PublicPlanContext): string {
  assertUsRatePlanEligibility(eligibility);
  if (!site.name || site.choice === 'skipped') throw new UtilityChangedError('Choose a utility first.');
  assertSiteCurrencySupportsPublicPlans(siteCurrency);
  return site.name;
}

async function medianUsage({ monthlyUsage, siteId, timezone, now }: PublicPlanContext) {
  const value = await monthlyUsage(siteId, timezone, now);
  if (value === null) return null;
  const rounded = Math.round(value * 1000) / 1000;
  return Object.is(rounded, -0) ? 0 : rounded;
}

async function resolvePublicRateForSite(
  urdb: Pick<UrdbApi, 'ratesEffectiveOn' | 'rateByLabel'>,
  utilityName: string,
  label: string,
  effectiveFrom: string,
  timezone: string,
  siteCurrency: string
): Promise<UrdbRate> {
  const selected = await urdb.rateByLabel(label);
  if (!selected) {
    throw new TariffValidationError('That public rate plan could not be found.');
  }
  assertUrdbRateCurrencyCompatible(selected, siteCurrency);

  const directMatch = normalizeUtilityName(selected.utility) === normalizeUtilityName(utilityName);
  if (!directMatch) {
    const inEffect = await urdb.ratesEffectiveOn(utilityName, effectiveFrom, timezone);
    if (!ownerPlanMatchesUtility(selected, utilityName, inEffect)) {
      throw new TariffValidationError('That rate plan is not listed for your utility.');
    }
  }

  return selected;
}

export async function listPublicPlans(
  context: PublicPlanContext & { repo: Pick<typeof timelineOps, 'loadSitePublicConversionContext'> },
  effectiveDate: string,
): Promise<PublicUtilityPlansResponse> {
  const { siteId, repo, urdb, timezone, siteCurrency, today } = context;
  const utility = requireUtility(context);
  const loadFallback = typeof repo.loadSitePublicConversionContext === 'function'
    ? repo.loadSitePublicConversionContext(siteId, effectiveDate)
    : Promise.resolve({ fallbackSellRate: 0, hasTeslaSellFallback: false });

  const [rates, medianMonthlyKwh, fallback] = await Promise.all([
    urdb.ratesEffectiveOn(utility, effectiveDate, timezone),
    medianUsage(context),
    loadFallback,
  ]);

  const plans: PublicUtilityPlanDTO[] = [];
  for (const rate of rates) {
    const converted = convertUrdbRateWithProvenance(rate, {
      siteCurrency,
      effectiveFrom: effectiveDate,
      effectiveTo: null,
      todaySiteLocal: today,
      medianMonthlyKwh,
      fallbackSellRate: fallback.fallbackSellRate,
      hasTeslaSellFallback: fallback.hasTeslaSellFallback,
    });
    if (!converted.ok) continue;
    plans.push({
      label: rate.label,
      name: converted.name,
      utilityName: utility,
      startDate: converted.revisionStart,
      revisionStart: converted.revisionStart,
      kind: converted.kind,
      isDefault: converted.isDefault,
      currency: siteCurrency,
      unit: 'kWh',
      holidaysUseWeekendSchedule: true,
      exportRateProvenance: converted.exportRateProvenance,
      seasons: converted.seasons,
      approximationNotes: converted.approximationNotes,
    });
  }

  plans.sort((a, b) => a.name.localeCompare(b.name) || a.label.localeCompare(b.label));

  return {
    utilityName: utility,
    effectiveDate,
    currency: siteCurrency,
    unit: 'kWh',
    plans,
  };
}

export async function preparePublicRateOutsideLock(
  context: PublicPlanContext,
  request: Pick<TariffSelectionRequest, 'scope' | 'effectiveFrom' | 'effectiveTo'>,
  label: string,
): Promise<PreparedPublicSelection> {
  const utilityName = requireUtility(context);
  const { urdb, timezone, siteCurrency, today } = context;
  const { effectiveFrom, effectiveTo, scope } = request;
  const [rate, medianMonthlyKwh] = await Promise.all([
    resolvePublicRateForSite(urdb, utilityName, label, effectiveFrom, timezone, siteCurrency),
    medianUsage(context),
  ]);

  // Reject unconvertible/unsupported public rates before acquiring any DB lock or loading spans.
  const check = convertUrdbRateWithProvenance(rate, {
    siteCurrency,
    effectiveFrom,
    effectiveTo,
    todaySiteLocal: today,
    medianMonthlyKwh,
    fallbackSellRate: 0,
    hasTeslaSellFallback: false,
  });
  if (!check.ok) {
    throw new TariffValidationError(check.reason);
  }

  let revisions: PreparedPublicSelection['revisions'];
  if (scope === 'reference' && effectiveTo !== null) {
    try {
      const expanded = await expandHistoryPeriod(
        { label, from: effectiveFrom, to: effectiveTo },
        {
          api: urdb,
          utilityName,
          timeZone: timezone,
          today,
          convert: { medianMonthlyKwh, fallbackSellRate: 0 },
        }
      );
      if (!expanded.length) throw new TariffValidationError('That public rate plan has no prices for this range.');
      revisions = expanded.map(({ from, to, label, revisionStart, pricingRate }) => ({
        effectiveFrom: from,
        effectiveTo: to,
        rate: pricingRate,
        label,
        revisionStart,
      }));
    } catch (error) {
      if (error instanceof HistoryPeriodError) throw new TariffValidationError(error.message);
      throw error;
    }
  } else if (scope === 'reference' && isFixedRate(rate)) {
    const inEffect = await urdb.ratesEffectiveOn(utilityName, today, timezone);
    const followed = await followedFixedRevisions(rate, inEffect, urdb.rateByLabel, timezone);
    revisions = referenceDesiredSpans([], followed, effectiveFrom).map(span => ({
      ...span,
      label: span.rate.label,
      revisionStart: urdbStartDate(span.rate) ?? span.effectiveFrom,
    }));
  }

  return {
    rate,
    preLockUtilityName: utilityName,
    medianMonthlyKwh,
    revisions,
  };
}
