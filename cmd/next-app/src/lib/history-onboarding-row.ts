import type { SiteHistoryTarget, SolarLayoutHistoryOutlook } from '@/features/solar/contracts/layout';
import type {
  OnboardingStatus, OnboardingPauseReason, OnboardingFinishReason,
  OnboardingWaitReason, SiteHistoryOnboardingRow,
} from '@/features/solar/contracts/history-onboarding';

export interface RawOnboardingRow {
  site_id: string;
  status: OnboardingStatus;
  pause_reason: OnboardingPauseReason | null;
  finish_reason: OnboardingFinishReason | null;
  checked_until: Date | string;
  oldest_checked: Date | string;
  history_start: Date | string | null;
  last_assessed_checked_days: number;
  detected_targets: string[] | null;
  sorted_checked_days: number | null;
  producing_days: number | null;
  clear_days: number | null;
  last_outlook: SolarLayoutHistoryOutlook | null;
  days_with_data: number;
  day_ledger_first_day: Date | string | null;
  day_ledger_types: string;
  checkpoint_ran_at: Date | string | null;
  checkpoint_azimuth_range_90: unknown;
  failures: number;
  next_attempt_at: Date | string | null;
  wait_reason: OnboardingWaitReason | null;
  lock_id: string | null;
  lock_expires_at: Date | string | null;
  updated_at: Date | string;
  created_at: Date | string;
}

function toDayString(value: Date | string): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value).slice(0, 10);
}

export function toNullableDate(value: Date | string | null | undefined): Date | null {
  if (!value) return null;
  return value instanceof Date ? value : new Date(value);
}

function toAzimuthRange(value: unknown): [number, number] | null {
  if (!Array.isArray(value) || value.length !== 2) return null;
  const a = Number(value[0]);
  const b = Number(value[1]);
  return Number.isFinite(a) && Number.isFinite(b) ? [a, b] : null;
}

export function mapRow(row: RawOnboardingRow): SiteHistoryOnboardingRow {
  return {
    siteId: row.site_id,
    status: row.status,
    pauseReason: row.pause_reason ?? null,
    finishReason: row.finish_reason ?? null,
    checkedUntil: toDayString(row.checked_until),
    oldestChecked: toDayString(row.oldest_checked),
    historyStart: row.history_start ? toDayString(row.history_start) : null,
    lastAssessedCheckedDays: Number(row.last_assessed_checked_days ?? 0),
    detectedTargets: (row.detected_targets as SiteHistoryTarget[] | null) ?? null,
    sortedCheckedDays: row.sorted_checked_days === null ? null : Number(row.sorted_checked_days),
    producingDays: row.producing_days === null ? null : Number(row.producing_days),
    clearDays: row.clear_days === null ? null : Number(row.clear_days),
    lastOutlook: row.last_outlook ?? null,
    daysWithData: Number(row.days_with_data ?? 0),
    dayLedgerFirstDay: row.day_ledger_first_day ? toDayString(row.day_ledger_first_day) : null,
    dayLedgerTypes: row.day_ledger_types ?? '',
    checkpointRanAt: toNullableDate(row.checkpoint_ran_at),
    checkpointAzimuthRange90: toAzimuthRange(row.checkpoint_azimuth_range_90),
    failures: Number(row.failures ?? 0),
    nextAttemptAt: toNullableDate(row.next_attempt_at),
    waitReason: row.wait_reason ?? null,
    lockId: row.lock_id ?? null,
    lockExpiresAt: toNullableDate(row.lock_expires_at),
    updatedAt: toNullableDate(row.updated_at) ?? new Date(),
    createdAt: toNullableDate(row.created_at) ?? new Date(),
  };
}
