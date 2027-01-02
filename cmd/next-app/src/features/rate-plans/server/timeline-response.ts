import { projectTariffSchedule } from '../domain/tariff-schedules';
import type {
  ExportRateProvenance,
  RateCountrySource,
  SiteTariffReattributionRow,
  Tariff,
  TariffSelectionCandidateKind,
  TariffSelectionChoiceKind,
  TariffSource,
} from '@/lib/db-types';
import { observedHolidayDates } from '@/lib/holidays';
import { mapSystemCostRows, type SystemCostRow } from '@/lib/system-costs';
import type {
  ReattributionStatusDTO,
  SiteBatteryDTO,
  SiteRateCountryDTO,
  SiteTariffsTimelineResponse,
  TariffApproximationNote,
  TariffPeriodDTO,
  TariffReviewPlanSnapshot,
  TariffVerificationSummary,
  TeslaSyncUnavailableDbReason,
} from '@/features/rate-plans/contracts/tariff-contract';
import type { TeslaSyncAttempt } from './tesla-tariff-sync-repo';
import { deriveRatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { isProtectedSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { teslaPlansMatch } from '../domain/tesla-plan';
import { pickActivePeriodForDate } from '../domain/effective-period';

export interface PeriodQueryRow {
  period_id: number;
  tariff_id: number;
  effective_from: string;
  effective_to: string | null;
  source: TariffSource;
  updated_by_user_id: string | null;
  updated_by_email: string | null;
  start_source?: import('@/lib/db-types').TariffStartSource | null;
  owner_history?: boolean;
  anchor_start?: string | null;
  name: string | null;
  version: number;
  content_hash: string | null;
  selection_id?: number | null;
  choice_kind?: TariffSelectionChoiceKind | null;
  candidate_kind?: TariffSelectionCandidateKind | null;
  selected_by_user_id?: string | null;
  urdb_label?: string | null;
  utility_name?: string | null;
  revision_start?: string | null;
  export_rate_provenance?: ExportRateProvenance | null;
  holidays_use_weekend?: boolean | null;
  approximation_notes?: unknown;
  verified_at?: Date | string | null;
  verified_by_user_id?: string | null;
  verified_by_email?: string | null;
  verified_tariff_id?: number | null;
  verified_content_hash?: string | null;
  verified_effective_from?: string | null;
  verified_effective_to?: string | null;
}

export interface LatestTeslaTariffSummary {
  id: number;
  name: string | null;
  updated: Date;
  content_hash: string | null;
}

export interface BuildSiteTariffsTimelineInput {
  siteId: string;
  timezone: string;
  currency: string;
  today: string;
  viewerUserId: string | null;
  periodRows: PeriodQueryRow[];
  referencePeriodRows?: PeriodQueryRow[];
  tariffMap: Map<number, Tariff>;
  /** Site.installed as a site-local YYYY-MM-DD. */
  siteInstalled: string;
  battery?: SiteBatteryDTO | null;
  systemCostRows?: SystemCostRow[];
  reattribution?: SiteTariffReattributionRow;
  latestTesla?: LatestTeslaTariffSummary;
  /** Site.json components.tou_capable, read from the Site row. */
  touCapable?: boolean;
  /** True when Site.json holds Tesla's tariff_content_v2. */
  hasTeslaContent?: boolean;
  /** The site's most recent Sync to Tesla attempt. */
  lastSync?: TeslaSyncAttempt | null;
  rateCountry?: string | null;
  rateCountrySource?: RateCountrySource | null;
  rateCountryUpdatedAt?: Date | string | null;
}

function resolveVerifiedSummary(
  r: Pick<
    PeriodQueryRow,
    | 'tariff_id'
    | 'content_hash'
    | 'verified_at'
    | 'verified_by_user_id'
    | 'verified_by_email'
    | 'verified_tariff_id'
    | 'verified_content_hash'
    | 'verified_effective_from'
    | 'verified_effective_to'
  >,
  effectiveFrom: string,
  effectiveTo: string | null,
  viewerUserId: string | null
): TariffVerificationSummary | null {
  if (!r.verified_at || !r.content_hash) return null;
  if (r.verified_tariff_id === null || r.verified_tariff_id === undefined) return null;
  if (Number(r.verified_tariff_id) !== Number(r.tariff_id)) return null;
  if (r.verified_content_hash !== r.content_hash) return null;
  if (r.verified_effective_from?.slice(0, 10) !== effectiveFrom) return null;
  const verifiedTo = r.verified_effective_to ? r.verified_effective_to.slice(0, 10) : null;
  if (verifiedTo !== effectiveTo) return null;
  const verifiedAt = toIsoOrNull(r.verified_at);
  if (!verifiedAt) return null;
  return {
    verifiedAt,
    verifiedByEmail: r.verified_by_email ?? null,
    verifiedByCurrentUser: viewerUserId !== null && r.verified_by_user_id === viewerUserId,
  };
}

function mapPeriodRowToDTO(
  r: PeriodQueryRow,
  viewerUserId: string | null,
  scheduleFor: (id: number) => ReturnType<typeof projectTariffSchedule> | undefined
): TariffPeriodDTO {
  const effectiveFrom = r.effective_from.slice(0, 10);
  const effectiveTo = r.effective_to ? r.effective_to.slice(0, 10) : null;
  const schedule = scheduleFor(Number(r.tariff_id));
  const hasProvenance =
    r.selection_id !== undefined ||
    r.choice_kind !== undefined ||
    r.urdb_label !== undefined ||
    r.verified_at !== undefined;
  const choiceKind: TariffSelectionChoiceKind | undefined = r.choice_kind
    ?? (hasProvenance ? (r.source === 'manual' || Boolean(r.updated_by_user_id) ? 'owner' : 'automatic') : undefined);
  const verification = hasProvenance
    ? resolveVerifiedSummary(r, effectiveFrom, effectiveTo, viewerUserId)
    : undefined;
  return {
    periodId: Number(r.period_id),
    tariffId: Number(r.tariff_id),
    name: r.name || 'Rate Plan',
    version: Number(r.version ?? 1),
    source: r.source,
    startSource: r.source === 'estimated' || (r.source === 'manual' && r.owner_history)
      ? 'urdb'
      : r.source === 'tesla' && !r.updated_by_user_id && r.choice_kind !== 'owner' && r.anchor_start?.slice(0, 10) === effectiveFrom
        ? r.start_source ?? null
        : null,
    effectiveFrom,
    effectiveTo,
    isCurrentToday: false,
    updatedBy: r.updated_by_user_id
      ? {
          email: r.updated_by_email ?? null,
          isCurrentUser: viewerUserId !== null && r.updated_by_user_id === viewerUserId,
        }
      : null,
    seasons: schedule?.seasons ?? [],
    ...(hasProvenance
      ? {
          selectionId: r.selection_id ?? null,
          choiceKind,
          ...(r.candidate_kind ? { candidateKind: r.candidate_kind } : {}),
          urdbLabel: r.urdb_label ?? null,
          verification: verification ?? null,
        }
      : {}),
  };
}

export function parseSiteBattery(row: {
  nameplate_energy?: string | number | null;
  nameplate_power?: string | number | null;
  backup_reserve_percent?: string | number | null;
}): SiteBatteryDTO | null {
  const energy = Number(row.nameplate_energy);
  if (!Number.isFinite(energy) || energy <= 0) return null;
  const power = Number(row.nameplate_power);
  const reserve = Number(row.backup_reserve_percent);
  return {
    nameplateEnergyWh: energy,
    nameplatePowerW: Number.isFinite(power) && power > 0 ? power : 0,
    backupReservePercent: Number.isFinite(reserve) ? reserve : 0,
  };
}

/**
 * Pure DTO mapping from `TariffEffectivePeriod` + `Tariff` rows to
 * `SiteTariffsTimelineResponse` v2. Shared by `TariffTimelineRepo.getTimeline`
 * and fixture generation.
 */
export function buildSiteTariffsTimelineResponse(
  input: BuildSiteTariffsTimelineInput
): SiteTariffsTimelineResponse {
  const {
    siteId,
    timezone,
    currency,
    today,
    viewerUserId,
    periodRows,
    referencePeriodRows = [],
    tariffMap,
    siteInstalled,
    battery = null,
    systemCostRows = [],
    reattribution,
    latestTesla,
    touCapable = false,
    hasTeslaContent = false,
    lastSync = null,
    rateCountry,
    rateCountrySource = null,
    rateCountryUpdatedAt = null,
  } = input;

  // A tariff can appear in several periods and again in the Tesla comparison.
  const schedules = new Map<number, ReturnType<typeof projectTariffSchedule>>();
  function scheduleFor(id: number) {
    const cached = schedules.get(id);
    if (cached) return cached;
    const tariff = tariffMap.get(id);
    if (!tariff) return undefined;
    const projected = projectTariffSchedule(tariff);
    schedules.set(id, projected);
    return projected;
  }

  const periods: TariffPeriodDTO[] = periodRows.map(r => mapPeriodRowToDTO(r, viewerUserId, scheduleFor));
  const referencePeriods: TariffPeriodDTO[] = referencePeriodRows
    .map(r => mapPeriodRowToDTO(r, viewerUserId, scheduleFor))
    .sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom) || a.periodId - b.periodId);

  const activeToday = pickActivePeriodForDate(periods, today);
  if (activeToday) activeToday.isCurrentToday = true;
  const activeRefToday = pickActivePeriodForDate(referencePeriods, today);
  if (activeRefToday) activeRefToday.isCurrentToday = true;

  // The plan chosen in PWUsage that is active today: any period a Tesla import won't replace
  // (the same isProtectedSpan rule TariffRepo.addTariffVersion applies), so a manual plan, a public
  // plan or a restored Tesla plan. The field keeps its wire name for older clients.
  const activeManualRow = periodRows.find(r => {
    const from = r.effective_from.slice(0, 10);
    const to = r.effective_to ? r.effective_to.slice(0, 10) : null;
    const chosenInPwusage = isProtectedSpan({
      source: r.source,
      updatedByUserId: r.updated_by_user_id,
      choiceKind: r.choice_kind ?? undefined,
    });
    return chosenInPwusage && from <= today && (to === null || to >= today);
  });
  // Compare plan content, not hashes: a Tesla import and the same rates stored by PWUsage can carry
  // different hashes. Fall back to the hash only when either tariff is not loaded.
  const activeManualTariff = activeManualRow ? scheduleFor(Number(activeManualRow.tariff_id)) : undefined;
  const latestTeslaTariff = latestTesla ? scheduleFor(Number(latestTesla.id)) : undefined;
  const differsFromActiveManual = Boolean(
    activeManualRow && latestTesla && (
      activeManualTariff && latestTeslaTariff
        ? !teslaPlansMatch(activeManualTariff.seasons, latestTeslaTariff.seasons, {
          eitherDaySpecific: activeManualTariff.daySpecific || latestTeslaTariff.daySpecific,
        })
        : latestTesla.content_hash !== activeManualRow.content_hash
    )
  );

  // Sync to Tesla availability uses stored state only (no Tesla call). The first applicable reason wins.
  const syncAvailable = differsFromActiveManual && touCapable && hasTeslaContent;
  const syncUnavailableReason: TeslaSyncUnavailableDbReason | null = !activeToday
    ? 'no_active_plan'
    : latestTesla && !differsFromActiveManual
      ? 'no_difference'
      : !touCapable
        ? 'not_tou_capable'
        : !latestTesla || !hasTeslaContent
          ? 'no_tesla_plan'
          : null;

  const currentYear = Number(today.slice(0, 4));
  const startYear = Math.min(
    currentYear,
    ...[...periods, ...referencePeriods].map(p => Number(p.effectiveFrom.slice(0, 4))).filter(Number.isFinite)
  );
  const endYear = currentYear + 1;
  const holidayYears: number[] = [];
  for (let y = startYear; y <= endYear; y++) {
    holidayYears.push(y);
  }

  let rateCountryDTO: SiteRateCountryDTO | undefined;
  if (rateCountry !== undefined) {
    const eligibility = deriveRatePlanEligibility(rateCountry);
    const hasIneligiblePublicSelection =
      eligibility !== 'us' &&
      [...periods, ...referencePeriods].some(
        p => p.source === 'estimated' && (p.choiceKind === 'owner' || p.updatedBy !== null)
      );
    rateCountryDTO = {
      countryCode: rateCountry ?? null,
      source: rateCountry ? (rateCountrySource ?? null) : null,
      updatedAt: toIsoOrNull(rateCountryUpdatedAt),
      eligibility,
      hasIneligiblePublicSelection,
    };
  }

  return {
    version: 2,
    siteId,
    timezone,
    currency,
    periods,
    referencePeriods,
    estimates: null,
    ...(rateCountryDTO ? { rateCountry: rateCountryDTO } : {}),
    battery,
    systemCosts: { siteInstalled, ...mapSystemCostRows(systemCostRows) },
    reattribution: toReattributionDTO(reattribution),
    holidayDates: holidayYears.flatMap(y => observedHolidayDates(y)),
    teslaSync: {
      latestTariffId: latestTesla ? Number(latestTesla.id) : null,
      latestTariffName: latestTesla?.name ?? null,
      latestUpdatedAt: toIsoOrNull(latestTesla?.updated),
      activeManualUpdatedAt: toIsoOrNull(activeManualRow ? tariffMap.get(Number(activeManualRow.tariff_id))?.updated : null),
      differsFromActiveManual,
      syncAvailable,
      syncUnavailableReason,
      lastSync: lastSync
        ? { status: lastSync.status, at: lastSync.finishedAt ?? lastSync.createdAt }
        : null,
    },
  };
}

function toReattributionDTO(row: SiteTariffReattributionRow | undefined): ReattributionStatusDTO | null {
  if (!row || row.status === 'idle') return null;
  return {
    status: row.status,
    fromDate: typeof row.from_date === 'string' ? row.from_date.slice(0, 10) : String(row.from_date).slice(0, 10),
    toDate: row.to_date ? (typeof row.to_date === 'string' ? row.to_date.slice(0, 10) : String(row.to_date).slice(0, 10)) : null,
    totalDays: Number(row.total_days),
    processedDays: Number(row.processed_days),
    updatedDays: Number(row.updated_days),
    lastError: row.last_error,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : new Date(row.updated_at).toISOString(),
  };
}

export function toIsoOrNull(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

export function parseApproximationNotes(raw: unknown): TariffApproximationNote[] {
  if (!Array.isArray(raw)) return [];
  const out: TariffApproximationNote[] = [];
  for (const item of raw) {
    if (
      item &&
      typeof item === 'object' &&
      'kind' in item &&
      'message' in item &&
      typeof item.kind === 'string' &&
      typeof item.message === 'string'
    ) {
      out.push({ kind: item.kind as TariffApproximationNote['kind'], message: item.message });
    }
  }
  return out;
}

/** The review compares Monday for weekdays and Saturday for weekends; say so when that hides days. */
export function daySpecificScheduleNote(planName: string): TariffApproximationNote {
  return {
    kind: 'day_specific_schedule',
    message: `${planName} has rates for specific days of the week. This review shows its Monday rates for weekdays `
      + 'and its Saturday rates for weekends; bills use the rates for each actual day.',
  };
}

export function buildSnapshotFromRow(
  row: PeriodQueryRow,
  tariff: Tariff | undefined,
  viewerUserId: string | null,
  defaultUtilityName: string | null
): TariffReviewPlanSnapshot {
  const schedule = tariff ? projectTariffSchedule(tariff) : undefined;
  const effectiveFrom = row.effective_from.slice(0, 10);
  const effectiveTo = row.effective_to ? row.effective_to.slice(0, 10) : null;
  const choiceKind: TariffSelectionChoiceKind = row.choice_kind
    ?? (row.source === 'manual' || Boolean(row.updated_by_user_id) ? 'owner' : 'automatic');
  const exportRateProvenance: ExportRateProvenance = row.export_rate_provenance
    ?? (row.source === 'tesla' ? 'tesla' : row.source === 'estimated' ? 'published' : 'manual');
  return {
    tariffId: Number(row.tariff_id),
    version: Number(row.version ?? tariff?.version ?? 1),
    periodId: Number(row.period_id),
    selectionId: row.selection_id !== undefined && row.selection_id !== null ? Number(row.selection_id) : null,
    name: row.name || tariff?.name || 'Rate Plan',
    utilityName: row.utility_name ?? (row.source === 'estimated' ? defaultUtilityName : null),
    source: row.source,
    choiceKind,
    urdbLabel: row.urdb_label ?? null,
    revisionStart: row.revision_start ? row.revision_start.slice(0, 10) : null,
    contentHash: row.content_hash ?? tariff?.content_hash ?? null,
    exportRateProvenance,
    holidaysUseWeekendSchedule: row.holidays_use_weekend ?? true,
    seasons: schedule?.seasons ?? [],
    approximationNotes: [
      ...parseApproximationNotes(row.approximation_notes),
      ...(tariff && schedule?.daySpecific ? [daySpecificScheduleNote(row.name || tariff.name || 'This plan')] : []),
    ],
    verification: resolveVerifiedSummary(row, effectiveFrom, effectiveTo, viewerUserId),
  };
}
