import { incompleteSlice, retryTime } from '../domain/onboarding-retry';
import { fillHistorySlice, type HistorySliceDeps } from './history-slice';
import { daysBetween, historyRange } from '../domain/history-range';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import type {
  OnboardingFinishReason,
  OnboardingPauseReason,
  OnboardingWaitReason,
  SiteHistoryOnboardingRow,
} from '@/features/solar/contracts/history-onboarding';
import { planMissingWindows } from '@/lib/importer';
import { logEvent } from '@/lib/observability';
import { readSolarHistoryDays } from '@/lib/history-day-reads';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import type { SiteSolarLayoutRow } from '@/features/solar/contracts/layout';
import { classifySolarDaysWasm, detectSolarLayoutWasm, evaluateHistoryCheckpointWasm } from '@/features/solar/server/solar-layout-wasm';
import { assessHistoryCheckpoint, priorAssessment } from './history-checkpoint';
import { isTeslaAuthError, TeslaRateLimitError } from '@/lib/tesla-fleet-errors';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { isTeslaConnectionRequired, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

export type OnboardingStepOutcome =
  | {
      outcome: 'advanced' | 'partial' | 'leased' | 'not_found' | 'unavailable';
      onboarding: SiteHistoryOnboardingRow | null;
      layout: SiteSolarLayoutRow | null;
    }
  | {
      outcome: 'finished';
      reason: OnboardingFinishReason;
      onboarding: SiteHistoryOnboardingRow;
      layout: SiteSolarLayoutRow | null;
    }
  | {
      outcome: 'paused';
      reason: OnboardingPauseReason;
      onboarding: SiteHistoryOnboardingRow;
      layout: SiteSolarLayoutRow | null;
    }
  | {
      outcome: 'waiting';
      until: Date;
      reason: OnboardingWaitReason;
      onboarding: SiteHistoryOnboardingRow;
      layout: SiteSolarLayoutRow | null;
    }
  | {
      outcome: 'rate_limited';
      retryAfterSeconds: number;
      retryAt: Date;
      onboarding: SiteHistoryOnboardingRow;
      layout: SiteSolarLayoutRow | null;
    };

export interface OnboardingServiceDeps {
  onboardingRepo?: Pick<
    HistoryOnboardingRepo,
    | 'getBySiteId'
    | 'ensureActive'
    | 'claimLease'
    | 'claimNextDue'
    | 'saveProgress'
    | 'pauseForAuth'
    | 'getUserHistoryRetryAfter'
    | 'setUserHistoryRetryAfter'
  >;
  solarLayoutRepo?: Pick<
    SolarLayoutRepo,
    'getBySiteId' | 'saveDetectionResult' | 'saveDetectionFailure'
  >;
  siteRepo?: Pick<SiteRepo, 'getSite' | 'getHistoryBackfillFrom' | 'repairConnection'>;
  planMissingWindows?: typeof planMissingWindows;
  createTeslaClientForSite?: typeof createTeslaClientForSite;
  ensureDataForRange?: HistorySliceDeps['ensureDataForRange'];
  readSolarDays?: typeof readSolarHistoryDays;
  classifySolarDays?: typeof classifySolarDaysWasm;
  evaluateCheckpoint?: typeof evaluateHistoryCheckpointWasm;
  detectSolarLayout?: typeof detectSolarLayoutWasm;
  now?: () => Date;
  clock?: () => number;
  lockIdFactory?: () => string;
}

export function resolveStepDeps(deps: OnboardingServiceDeps) {
  return {
    onboardingRepo: deps.onboardingRepo ?? new HistoryOnboardingRepo(),
    solarLayoutRepo: deps.solarLayoutRepo ?? new SolarLayoutRepo(),
    siteRepo: deps.siteRepo ?? new SiteRepo(),
    planMissing: deps.planMissingWindows ?? planMissingWindows,
    createClient: deps.createTeslaClientForSite ?? createTeslaClientForSite,
    ensureDataForRange: deps.ensureDataForRange,
    readSolarDays: deps.readSolarDays ?? readSolarHistoryDays,
    classifyDays: deps.classifySolarDays ?? classifySolarDaysWasm,
    evaluateCheckpoint: deps.evaluateCheckpoint ?? evaluateHistoryCheckpointWasm,
    detectLayout: deps.detectSolarLayout ?? detectSolarLayoutWasm,
    now: deps.now ?? (() => new Date()),
  };
}

export function rateLimited(
  retryAt: Date, now: Date, onboarding: SiteHistoryOnboardingRow, layout: SiteSolarLayoutRow | null,
): OnboardingStepOutcome {
  return {
    outcome: 'rate_limited',
    retryAfterSeconds: Math.max(Math.ceil((retryAt.getTime() - now.getTime()) / 1000), 1),
    retryAt, onboarding, layout,
  };
}

export async function executeClaimedStep(params: {
  site: NonNullable<Awaited<ReturnType<SiteRepo['getSite']>>>;
  claimed: SiteHistoryOnboardingRow;
  layout: SiteSolarLayoutRow | null;
  lockId: string;
  timeZone: string;
  connectionUserId: string;
  deps: ReturnType<typeof resolveStepDeps>;
}): Promise<OnboardingStepOutcome> {
  const { site, claimed, lockId, timeZone, connectionUserId, deps } = params;
  let layout = params.layout;
  const siteId = site.id;

  const { checkedUntil, oldestChecked, historyStart, failures } = claimed;
  const progress = { checkedUntil, oldestChecked, historyStart, failures };
  let daysWithData = claimed.daysWithData;

  async function pauseForReconnect(): Promise<OnboardingStepOutcome> {
    const paused = await deps.onboardingRepo.pauseForAuth(siteId, lockId, 'reconnect_tesla');
    return { outcome: 'paused', reason: 'reconnect_tesla', onboarding: paused ?? claimed, layout };
  }

  // A retry can retain imported days, but it must never replace the last completed assessment.
  async function saveRetry(waitReason: OnboardingWaitReason | null, nextAttemptAt: Date | null) {
    const saved = await deps.onboardingRepo.saveProgress(siteId, lockId, {
      status: 'active', oldestChecked: progress.oldestChecked, historyStart: progress.historyStart,
      ...priorAssessment(claimed),
      daysWithData, failures: progress.failures, nextAttemptAt, waitReason,
    });
    return saved ?? claimed;
  }

  try {
    const slice = await fillHistorySlice(site, timeZone, layout, progress, deps);
    if (slice.status === 'reconnect') return await pauseForReconnect();
    if (slice.status === 'partial') {
      progress.failures += 1;
      const retry = incompleteSlice(deps.now(), progress.failures, slice.totalWindows);
      const onboarding = await saveRetry(retry?.reason ?? null, retry?.until ?? null);
      if (retry) return { outcome: 'waiting', ...retry, onboarding, layout };
      return { outcome: 'partial', onboarding, layout };
    }

    const { oldestChecked: nextOldestChecked, historyStart: historyStartDay } = progress;
    const range = historyRange(checkedUntil, historyStartDay);
    const checkedDays = daysBetween(nextOldestChecked, claimed.checkedUntil);
    const { oneYearBound } = range;
    const atBound = nextOldestChecked <= range.bound;
    async function readCheckpointDays() {
      const solarDays = await deps.readSolarDays({
        siteId, timeZone, fromDay: nextOldestChecked, endDay: claimed.checkedUntil,
      });
      daysWithData = solarDays.filter(day => day.samples.length > 0).length;
      return solarDays;
    }

    const checkpoint = await assessHistoryCheckpoint({
      siteId, timeZone, layout, claimed, checkedDays, atBound, historyStartDay, oneYearBound,
      readCheckpointDays, deps,
    });
    layout = checkpoint.layout;
    const { finishReason } = checkpoint;

    const saved = await deps.onboardingRepo.saveProgress(siteId, lockId, {
      status: finishReason ? 'finished' : 'active',
      finishReason,
      oldestChecked: nextOldestChecked,
      historyStart: historyStartDay,
      ...checkpoint.assessment,
      daysWithData,
      failures: progress.failures,
      nextAttemptAt: null,
      waitReason: null,
    });

    const finalOnboarding = saved ?? claimed;
    if (finishReason) {
      return {
        outcome: 'finished',
        reason: finishReason,
        onboarding: finalOnboarding,
        layout,
      };
    }

    return {
      outcome: 'advanced',
      onboarding: finalOnboarding,
      layout,
    };
  } catch (error) {
    const currentNow = deps.now();
    if (error instanceof TeslaRateLimitError) {
      await deps.onboardingRepo.setUserHistoryRetryAfter(connectionUserId, error.retryAt);
      const onboarding = await saveRetry('tesla_limited', error.retryAt);
      return rateLimited(error.retryAt, currentNow, onboarding, layout);
    }

    if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
      await deps.siteRepo.repairConnection(siteId);
      return pauseForReconnect();
    }

    let retryAt: Date;
    if (error instanceof TeslaRefreshBackoffError) {
      retryAt = new Date(error.retryAfter);
    } else {
      progress.failures += 1;
      retryAt = retryTime(currentNow, progress.failures);
      logEvent('warn', 'solar.onboarding.step.error', {
        siteId,
        failures: progress.failures,
        errorMessage: error instanceof Error ? error.message : String(error),
      });
    }
    const onboarding = await saveRetry('retrying', retryAt);
    return {
      outcome: 'waiting',
      until: retryAt,
      reason: 'retrying',
      onboarding,
      layout,
    };
  }
}
