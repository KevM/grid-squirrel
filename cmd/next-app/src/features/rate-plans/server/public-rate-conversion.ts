import { roundRate } from '../domain/rate-precision';
import type {
  ExportRateProvenance,
  TariffApproximationNote,
  TariffReviewPlanSnapshot,
  TariffSeasonInput,
} from '@/features/rate-plans/contracts/tariff-contract';
import { tariffContentHash } from '@/lib/importer/tariff-parser';
import { type ConversionInputsRecord } from './tariff-selection';
import { compileSeasonsToParsedTariff, TariffValidationError, validateTariffPlanInput } from '@/features/rate-plans/domain/tariff-timeline';
import { type ResolvedPublicCandidatePlan } from './tariff-timeline-repo';
import { isFixedRate, urdbRateToSeasons } from '@/features/rate-plans/domain/urdb/convert';
import { urdbStartDate } from '@/features/rate-plans/domain/urdb/match';
import type { UrdbRate } from '@/lib/urdb/types';

type UrdbRateWithCurrency = UrdbRate & { currency?: unknown };

export function assertSiteCurrencySupportsPublicPlans(siteCurrency: string): void {
  const normalized = siteCurrency.trim().toUpperCase();
  if (normalized !== 'USD') {
    throw new TariffValidationError(
      `Public utility rate plans are billed in USD and cannot be applied to a site in ${normalized}.`
    );
  }
}

export function assertUrdbRateCurrencyCompatible(rate: UrdbRateWithCurrency, siteCurrency: string): void {
  const normalizedSite = siteCurrency.trim().toUpperCase();
  assertSiteCurrencySupportsPublicPlans(normalizedSite);
  if (rate.currency !== undefined && rate.currency !== null) {
    if (typeof rate.currency !== 'string' || rate.currency.trim().toUpperCase() !== normalizedSite) {
      const rateCurrency = typeof rate.currency === 'string' ? rate.currency.trim().toUpperCase() : 'unknown';
      throw new TariffValidationError(
        `This public rate plan uses ${rateCurrency} and does not match your site currency (${normalizedSite}).`
      );
    }
  }
}

function collectUsedScheduleIndices(rate: UrdbRate): number[] {
  const indices = new Set<number>();
  for (const schedule of [rate.energyweekdayschedule, rate.energyweekendschedule]) {
    for (const row of schedule ?? []) {
      for (const idx of row) {
        if (Number.isInteger(idx)) indices.add(idx);
      }
    }
  }
  return [...indices];
}

export type PublicRateConversionResult =
  | {
      ok: true;
      name: string;
      seasons: TariffSeasonInput[];
      contentHash: string;
      revisionStart: string;
      kind: 'fixed' | 'time_of_use';
      isDefault: boolean;
      exportRateProvenance: ExportRateProvenance;
      approximationNotes: TariffApproximationNote[];
    }
  | { ok: false; reason: string };

export function convertUrdbRateWithProvenance(
  rate: UrdbRateWithCurrency,
  ctx: {
    siteCurrency: string;
    effectiveFrom: string;
    effectiveTo: string | null;
    todaySiteLocal: string;
    medianMonthlyKwh: number | null;
    fallbackSellRate: number;
    hasTeslaSellFallback: boolean;
    hasActualSellFallback?: boolean;
  }
): PublicRateConversionResult {
  try {
    assertUrdbRateCurrencyCompatible(rate, ctx.siteCurrency);
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : 'Currency is incompatible.' };
  }

  const revisionStart = urdbStartDate(rate);
  if (revisionStart === null) {
    return { ok: false, reason: 'This public rate plan is missing an effective start date.' };
  }

  const converted = urdbRateToSeasons(rate, {
    medianMonthlyKwh: ctx.medianMonthlyKwh,
    fallbackSellRate: ctx.fallbackSellRate,
  });
  if (!converted.ok) {
    return {
      ok: false,
      reason: 'This public rate plan cannot be converted into supported seasons and rate periods.',
    };
  }

  let validated;
  try {
    validated = validateTariffPlanInput(
      {
        name: converted.name,
        effectiveFrom: ctx.effectiveFrom,
        effectiveTo: ctx.effectiveTo,
        seasons: converted.seasons,
      },
      ctx.todaySiteLocal
    );
  } catch (err) {
    return {
      ok: false,
      reason: err instanceof Error ? err.message : 'This public rate plan uses unsupported rates or schedule periods.',
    };
  }

  const usedIndices = collectUsedScheduleIndices(rate);
  const structure = rate.energyratestructure ?? [];
  const hasTieredUsage = usedIndices.some(idx => (structure[idx]?.length ?? 0) > 1);
  const allExportsPublished = usedIndices.every(idx => {
    const sell = structure[idx]?.[0]?.sell;
    return typeof sell === 'number' && Number.isFinite(sell);
  });

  const approximationNotes: TariffApproximationNote[] = [];
  if (hasTieredUsage) {
    approximationNotes.push({
      kind: 'tier_blended',
      message:
        ctx.medianMonthlyKwh !== null && ctx.medianMonthlyKwh > 0
          ? `Tiered grid rates were blended using your recent monthly home use (${Math.round(ctx.medianMonthlyKwh)} kWh/month).`
          : 'Tiered grid rates use the base tier because recent monthly home use is unavailable.',
    });
  }

  let exportRateProvenance: ExportRateProvenance;
  if (allExportsPublished) {
    exportRateProvenance = 'published';
  } else if (rate.dgrules === 'Net Metering') {
    exportRateProvenance = 'net_metering';
    approximationNotes.push({
      kind: 'export_net_metering_assumed',
      message:
        'Export rates match grid rates under Net Metering rules because separate export prices were not published.',
    });
  } else if (ctx.hasActualSellFallback) {
    exportRateProvenance = 'inherited';
    approximationNotes.push({
      kind: 'other',
      message: 'Export rates use the rate from your rate plan because the utility did not publish separate export prices for this comparison.',
    });
  } else if (ctx.hasTeslaSellFallback) {
    exportRateProvenance = 'inherited';
    approximationNotes.push({
      kind: 'export_inherited_from_tesla',
      message:
        'Export rates were inherited from your saved Tesla rate plan rather than published in public utility rates.',
    });
  } else {
    exportRateProvenance = 'inherited';
    approximationNotes.push({
      kind: 'export_fallback_zero',
      message: 'Public utility rates did not publish export prices, so export rates default to $0.00/kWh.',
    });
  }

  const parsed = compileSeasonsToParsedTariff(validated.name, validated.seasons);
  const contentHash = tariffContentHash(parsed);

  return {
    ok: true,
    name: validated.name,
    seasons: validated.seasons,
    contentHash,
    revisionStart,
    kind: isFixedRate(rate) ? 'fixed' : 'time_of_use',
    isDefault: Boolean(rate.is_default),
    exportRateProvenance,
    approximationNotes,
  };
}

export function buildResolvedPublicPlan(ctx: {
  rate: UrdbRate;
  siteCurrency: string;
  utilityName: string;
  effectiveFrom: string;
  effectiveTo: string | null;
  todaySiteLocal: string;
  medianMonthlyKwh: number | null;
  fallbackSellRate: number;
  hasTeslaSellFallback: boolean;
  hasActualSellFallback?: boolean;
}): ResolvedPublicCandidatePlan {
  const conversion = convertUrdbRateWithProvenance(ctx.rate, ctx);
  if (!conversion.ok) {
    throw new TariffValidationError(conversion.reason);
  }

  const candidatePlan: TariffReviewPlanSnapshot = {
    tariffId: null,
    version: null,
    periodId: null,
    selectionId: null,
    name: conversion.name,
    utilityName: ctx.utilityName,
    source: 'estimated',
    choiceKind: 'owner',
    urdbLabel: ctx.rate.label,
    revisionStart: conversion.revisionStart,
    contentHash: conversion.contentHash,
    exportRateProvenance: conversion.exportRateProvenance,
    holidaysUseWeekendSchedule: true,
    seasons: conversion.seasons,
    approximationNotes: conversion.approximationNotes,
    verification: null,
  };

  const conversionInputs: ConversionInputsRecord = {
    medianMonthlyKwh: ctx.medianMonthlyKwh,
    fallbackSellRate: roundRate(ctx.fallbackSellRate),
    hasTeslaSellFallback: ctx.hasTeslaSellFallback,
    ...(ctx.hasActualSellFallback !== undefined ? { hasActualSellFallback: ctx.hasActualSellFallback } : {}),
    siteCurrency: ctx.siteCurrency,
  };

  return {
    candidatePlan,
    applyCandidate: {
      kind: 'public',
      name: conversion.name,
      seasons: conversion.seasons,
      urdbLabel: ctx.rate.label,
      utilityName: ctx.utilityName,
      revisionStart: conversion.revisionStart,
      exportRateProvenance: conversion.exportRateProvenance,
      approximationNotes: conversion.approximationNotes,
      holidaysUseWeekendSchedule: true,
    },
    conversionInputs,
  };
}
