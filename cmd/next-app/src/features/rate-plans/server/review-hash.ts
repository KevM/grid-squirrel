import { createHash } from 'crypto';
import type {
  TariffReviewAffectedInterval,
  TariffReviewPlanSnapshot,
  TariffReviewUnchangedPeriod,
  TariffSeasonInput,
  TariffSelectionRequest,
  TariffSelectionScope,
  TimePeriodWindowInput,
} from '@/features/rate-plans/contracts/tariff-contract';
import { MONTH_MAX_DAYS } from '../domain/season-calendar';
import { roundRate } from '../domain/rate-precision';

export type FollowedReferencePlan = { label: string | null; from: string | null };

export type ConversionInputsRecord = Record<string, string | number | boolean | null>;

export interface TariffSelectionReviewHashInput {
  siteId: string;
  scope: TariffSelectionScope;
  request: TariffSelectionRequest;
  currency: string;
  timezone: string;
  holidaysUseWeekendSchedule: boolean;
  eligibility: string | null;
  conversionInputs: ConversionInputsRecord | null;
  followedReference?: FollowedReferencePlan;
  recalculatesHistory: boolean;
  recalculationRange: { fromDate: string; toDate: string | null } | null;
  candidatePlan: TariffReviewPlanSnapshot | null;
  affectedIntervals: TariffReviewAffectedInterval[];
  unchangedOutsidePeriods: TariffReviewUnchangedPeriod[];
}

export function canonicalizeValue(value: unknown): unknown {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => canonicalizeValue(item));
  }
  const obj = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(obj).sort()) {
    const entry = obj[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeValue(entry);
    }
  }
  return sorted;
}

function canonicalizeWindow(window: TimePeriodWindowInput): TimePeriodWindowInput {
  return {
    touName: window.touName,
    fromHour: window.fromHour,
    fromMinute: window.fromMinute,
    toHour: window.toHour,
    toMinute: window.toMinute,
    buyRate: roundRate(window.buyRate),
    sellRate: roundRate(window.sellRate),
  };
}

function canonicalizeSeason(season: TariffSeasonInput): TariffSeasonInput {
  const sortWindows = (windows: TimePeriodWindowInput[]): TimePeriodWindowInput[] =>
    [...windows]
      .map(canonicalizeWindow)
      .sort((a, b) =>
        a.fromHour - b.fromHour ||
        a.fromMinute - b.fromMinute ||
        a.toHour - b.toHour ||
        a.toMinute - b.toMinute ||
        a.touName.localeCompare(b.touName)
      );

  return {
    name: season.name,
    fromMonth: season.fromMonth,
    toMonth: season.toMonth,
    ...(season.fromDay !== undefined ? { fromDay: season.fromDay } : {}),
    ...(season.toDay !== undefined ? { toDay: season.toDay } : {}),
    weekdayPeriods: sortWindows(season.weekdayPeriods),
    weekendPeriods: sortWindows(season.weekendPeriods),
  };
}

function canonicalizePlanSnapshot(plan: TariffReviewPlanSnapshot | null): TariffReviewPlanSnapshot | null {
  if (plan === null) return null;
  return {
    ...plan,
    seasons: [...plan.seasons]
      .map(canonicalizeSeason)
      .sort((a, b) =>
        a.fromMonth - b.fromMonth ||
        (a.fromDay ?? 1) - (b.fromDay ?? 1) ||
        a.toMonth - b.toMonth ||
        (a.toDay ?? MONTH_MAX_DAYS[a.toMonth - 1]) - (b.toDay ?? MONTH_MAX_DAYS[b.toMonth - 1]) ||
        a.name.localeCompare(b.name)
      ),
    approximationNotes: [...plan.approximationNotes].sort((a, b) =>
      a.kind.localeCompare(b.kind) || a.message.localeCompare(b.message)
    ),
  };
}

/**
 * Deterministic SHA-256 fingerprint covering the canonical request, candidate content,
 * affected intervals, outside periods, restoration provenance, conversion inputs, eligibility,
 * and the followed plan for reference selections.
 */
export function computeTariffSelectionReviewHash(input: TariffSelectionReviewHashInput): string {
  const canonicalPayload = canonicalizeValue({
    version: 1,
    siteId: input.siteId,
    scope: input.scope,
    request:
      input.request.candidate.kind === 'manual'
        ? {
            ...input.request,
            candidate: {
              kind: 'manual',
              name: input.request.candidate.name,
              seasons: [...input.request.candidate.seasons]
                .map(canonicalizeSeason)
                .sort((a, b) =>
                  a.fromMonth - b.fromMonth ||
                  (a.fromDay ?? 1) - (b.fromDay ?? 1) ||
                  a.name.localeCompare(b.name)
                ),
            },
          }
        : input.request,
    currency: input.currency,
    timezone: input.timezone,
    holidaysUseWeekendSchedule: input.holidaysUseWeekendSchedule,
    eligibility: input.eligibility,
    conversionInputs: input.conversionInputs,
    followedReference: input.followedReference,
    recalculatesHistory: input.recalculatesHistory,
    recalculationRange: input.recalculationRange,
    candidatePlan: canonicalizePlanSnapshot(input.candidatePlan),
    affectedIntervals: input.affectedIntervals.map(interval => ({
      effectiveFrom: interval.effectiveFrom,
      effectiveTo: interval.effectiveTo,
      kind: interval.kind,
      before: canonicalizePlanSnapshot(interval.before),
      after: canonicalizePlanSnapshot(interval.after),
      seasons: interval.seasons,
      restoration: interval.restoration,
    })),
    unchangedOutsidePeriods: input.unchangedOutsidePeriods.map(period => ({
      effectiveFrom: period.effectiveFrom,
      effectiveTo: period.effectiveTo,
      relation: period.relation,
      wasTrimmed: period.wasTrimmed,
      originalEffectiveFrom: period.originalEffectiveFrom,
      originalEffectiveTo: period.originalEffectiveTo,
      plan: canonicalizePlanSnapshot(period.plan),
    })),
  });

  return createHash('sha256').update(JSON.stringify(canonicalPayload)).digest('hex');
}
