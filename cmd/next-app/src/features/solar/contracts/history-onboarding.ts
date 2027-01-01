import type { SiteHistoryTarget, SolarLayoutHistoryOutlook } from './layout';

export interface StoredHistorySummary {
  storedDays: number;
  earliestDay: string | null;
  latestDay: string | null;
}

export type OnboardingStatus = 'active' | 'running' | 'paused' | 'finished';
export type OnboardingPauseReason = 'reconnect_tesla' | 'sign_in';
export type OnboardingFinishReason =
  | 'layout_found'
  | 'layout_already_usable'
  | 'reached_history_start'
  | 'reached_one_year'
  | 'no_solar_production'
  | 'location_needed'
  | 'detector_needs_other_action'
  | 'history_unavailable';
export type OnboardingWaitReason = 'retrying' | 'busy' | 'tesla_limited';

export interface SiteHistoryOnboardingRow extends OnboardingProgress {
  siteId: string;
  status: OnboardingStatus;
  pauseReason: OnboardingPauseReason | null;
  finishReason: OnboardingFinishReason | null;
  checkedUntil: string;
  lockId: string | null;
  lockExpiresAt: Date | null;
  updatedAt: Date;
  createdAt: Date;
}

// A lease holder writes exactly this progress. Identity, lease and timestamps
// belong to storage and cannot be replaced by a checkpoint.
interface OnboardingProgress {
  oldestChecked: string;
  historyStart: string | null;
  lastAssessedCheckedDays: number;
  detectedTargets: SiteHistoryTarget[] | null;
  sortedCheckedDays: number | null;
  producingDays: number | null;
  clearDays: number | null;
  lastOutlook: SolarLayoutHistoryOutlook | null;
  daysWithData: number;
  dayLedgerFirstDay: string | null;
  dayLedgerTypes: string;
  checkpointRanAt: Date | null;
  checkpointAzimuthRange90: [number, number] | null;
  failures: number;
  nextAttemptAt: Date | null;
  waitReason: OnboardingWaitReason | null;
}

export interface SaveOnboardingProgressInput extends OnboardingProgress {
  status: 'active' | 'finished';
  finishReason?: OnboardingFinishReason | null;
}
