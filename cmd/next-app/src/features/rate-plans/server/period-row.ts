import type {
  ExportRateProvenance, Tariff, TariffSelectionCandidateKind, TariffSelectionChoiceKind, TariffSource,
} from '@/lib/db-types';
import type {
  TariffApproximationNote, TariffPeriodDTO, TariffReviewPlanSnapshot, TariffVerificationSummary,
} from '../contracts/tariff-contract';
import { projectTariffSchedule } from '../domain/tariff-schedules';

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

function periodIdentity(row: PeriodQueryRow, viewerUserId: string | null) {
  const effectiveFrom = row.effective_from.slice(0, 10);
  const effectiveTo = row.effective_to ? row.effective_to.slice(0, 10) : null;
  const choiceKind: TariffSelectionChoiceKind = row.choice_kind
    ?? (row.source === 'manual' || Boolean(row.updated_by_user_id) ? 'owner' : 'automatic');
  return {
    effectiveFrom, effectiveTo, choiceKind,
    verification: resolveVerifiedSummary(row, effectiveFrom, effectiveTo, viewerUserId),
  };
}

export function mapPeriodRowToDTO(
  r: PeriodQueryRow,
  viewerUserId: string | null,
  scheduleFor: (id: number) => ReturnType<typeof projectTariffSchedule> | undefined
): TariffPeriodDTO {
  const { effectiveFrom, effectiveTo, choiceKind, verification } = periodIdentity(r, viewerUserId);
  const schedule = scheduleFor(Number(r.tariff_id));
  const hasProvenance =
    r.selection_id !== undefined ||
    r.choice_kind !== undefined ||
    r.urdb_label !== undefined ||
    r.verified_at !== undefined;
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
          verification,
        }
      : {}),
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
  const { choiceKind, verification } = periodIdentity(row, viewerUserId);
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
    verification,
  };
}
