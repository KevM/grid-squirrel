import { mapPeriodRowToDTO, toIsoOrNull, type PeriodQueryRow } from './period-row';
export type { PeriodQueryRow } from './period-row';
import { visibleReattributionStatus } from './reattribution-status';
import { projectTariffSchedule } from '../domain/tariff-schedules';
import type {
  RateCountrySource,
  SiteTariffReattributionRow,
  Tariff,
} from '@/lib/db-types';
import { observedHolidayDates } from '@/lib/holidays';
import { mapSystemCostRows, type SystemCostRow } from '@/lib/system-costs';
import type {
  SiteBatteryDTO,
  SiteRateCountryDTO,
  SiteTariffsTimelineResponse,
  TariffPeriodDTO,
  TeslaSyncUnavailableDbReason,
} from '@/features/rate-plans/contracts/tariff-contract';
import type { TeslaSyncAttempt } from './tesla-tariff-sync-repo';
import { deriveRatePlanEligibility } from '@/features/rate-plans/domain/rate-plan-eligibility';
import { isProtectedSpan } from '@/features/rate-plans/domain/tariff-timeline';
import { teslaPlansMatch } from '../domain/tesla-plan';
import { pickActivePeriodForDate } from '../domain/effective-period';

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
    reattribution: visibleReattributionStatus(reattribution),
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
