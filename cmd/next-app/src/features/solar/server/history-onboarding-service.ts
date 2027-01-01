import { incompleteSlice, retryTime } from '../domain/onboarding-retry';
import { siteHistoryStart } from '@/lib/site-history-start';
import { randomUUID } from 'node:crypto';
import { daysBetween, historyRange, storedThrough } from '../domain/history-range';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import { HistoryOnboardingRepo } from '@/lib/history-onboarding-repo';
import type {
  OnboardingFinishReason,
  OnboardingPauseReason,
  OnboardingWaitReason,
  SiteHistoryOnboardingRow,
} from '@/features/solar/contracts/history-onboarding';
import { Importer, planMissingWindows } from '@/lib/importer';
import { logEvent } from '@/lib/observability';
import { readSolarHistoryDays } from '@/lib/history-day-reads';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import type { SiteSolarLayoutRow } from '@/features/solar/contracts/layout';
import { classifySolarDaysWasm, detectSolarLayoutWasm, evaluateHistoryCheckpointWasm } from '@/features/solar/server/solar-layout-wasm';
import { assessHistoryCheckpoint, priorAssessment } from './history-checkpoint';
import { isTeslaAuthError, TeslaRateLimitError } from '@/lib/tesla-client';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { isTeslaConnectionRequired, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

export const FILL_BUDGET = { maxWindows: 3, maxTimeMs: 15_000 } as const;

const DEFAULT_INTERACTIVE_LEASE_SECONDS = 45;
const DEFAULT_CRON_LEASE_SECONDS = 90;
const CRON_MAX_TIME_MS = 35_000;
const CRON_MAX_SITES = 3;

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
  ensureDataForRange?: (
    client: NonNullable<Awaited<ReturnType<typeof createTeslaClientForSite>>>,
    siteId: string,
    start: Date,
    end: Date,
  ) => Promise<{ complete: boolean; totalWindows: number }>;
  readSolarDays?: typeof readSolarHistoryDays;
  classifySolarDays?: typeof classifySolarDaysWasm;
  evaluateCheckpoint?: typeof evaluateHistoryCheckpointWasm;
  detectSolarLayout?: typeof detectSolarLayoutWasm;
  now?: () => Date;
  clock?: () => number;
  lockIdFactory?: () => string;
}

export interface OnboardSitesResult {
  checked: number;
  sites: Array<{
    siteId: string;
    outcome: OnboardingStepOutcome['outcome'];
  }>;
  stopped?: 'time-budget' | 'rate-limited';
}

function resolveStepDeps(deps: OnboardingServiceDeps) {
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

export async function runOnboardingStepForSite(
  siteId: string,
  options: { leaseSeconds?: number; deps?: OnboardingServiceDeps } = {},
): Promise<OnboardingStepOutcome> {
  const deps = options.deps ?? {};
  const stepDeps = resolveStepDeps(deps);
  const { onboardingRepo, solarLayoutRepo, siteRepo, now } = stepDeps;
  const lockIdFactory = deps.lockIdFactory ?? randomUUID;
  const leaseSeconds = options.leaseSeconds ?? DEFAULT_INTERACTIVE_LEASE_SECONDS;

  const site = await siteRepo.getSite(siteId);
  if (!site) {
    return { outcome: 'not_found', onboarding: null, layout: null };
  }
  if (!site.timezone) {
    return { outcome: 'unavailable', onboarding: null, layout: null };
  }

  const timeZone = site.timezone;
  const siteToday = formatSiteDate(now(), timeZone);
  const existing = await onboardingRepo.ensureActive(siteId, siteToday);
  const layout = await solarLayoutRepo.getBySiteId(siteId);

  if (existing.status === 'paused') {
    return {
      outcome: 'paused',
      reason: existing.pauseReason ?? 'reconnect_tesla',
      onboarding: existing,
      layout,
    };
  }
  if (existing.status === 'finished') {
    return {
      outcome: 'finished',
      reason: existing.finishReason ?? 'reached_one_year',
      onboarding: existing,
      layout,
    };
  }

  const connectionUserId = site.token_owner_id ?? site.user_id ?? '';
  const userRetryAfter = await onboardingRepo.getUserHistoryRetryAfter(connectionUserId);
  const currentNow = now();
  if (userRetryAfter && userRetryAfter > currentNow) {
    return {
      outcome: 'rate_limited',
      retryAfterSeconds: Math.max(Math.ceil((userRetryAfter.getTime() - currentNow.getTime()) / 1000), 1),
      retryAt: userRetryAfter,
      onboarding: existing,
      layout,
    };
  }

  if (existing.nextAttemptAt && existing.nextAttemptAt > currentNow) {
    return {
      outcome: 'waiting',
      until: existing.nextAttemptAt,
      reason: existing.waitReason ?? 'retrying',
      onboarding: existing,
      layout,
    };
  }

  const lockId = lockIdFactory();
  const claimed = await onboardingRepo.claimLease(siteId, lockId, leaseSeconds);
  if (!claimed) {
    const latest = await onboardingRepo.getBySiteId(siteId);
    return { outcome: 'leased', onboarding: latest ?? existing, layout };
  }

  return executeClaimedStep({
    site,
    claimed,
    layout,
    lockId,
    timeZone,
    connectionUserId,
    deps: stepDeps,
  });
}

async function executeClaimedStep(params: {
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

  let historyStartDay = claimed.historyStart;
  let range = historyRange(claimed.checkedUntil, historyStartDay);
  let nextOldestChecked = claimed.oldestChecked;
  let failures = claimed.failures;
  let daysWithData = claimed.daysWithData;

  // A retry can retain imported days, but it must never replace the last completed assessment.
  async function saveRetry(waitReason: OnboardingWaitReason | null, nextAttemptAt: Date | null) {
    const saved = await deps.onboardingRepo.saveProgress(siteId, lockId, {
      status: 'active', oldestChecked: nextOldestChecked, historyStart: historyStartDay,
      ...priorAssessment(claimed),
      daysWithData, failures, nextAttemptAt, waitReason,
    });
    return saved ?? claimed;
  }

  try {
    if (claimed.oldestChecked > range.bound) {
      const boundaryDate = await deps.siteRepo.getHistoryBackfillFrom(siteId);
      historyStartDay = siteHistoryStart(site.installed, boundaryDate, timeZone).toString();

      range = historyRange(claimed.checkedUntil, historyStartDay);
      const fromDay = range.sliceStart(claimed.oldestChecked);

      if (fromDay < claimed.oldestChecked) {
        const start = parseSiteLocalDateToMidnight(fromDay, timeZone);
        const end = parseSiteLocalDateToMidnight(claimed.oldestChecked, timeZone);
        const missing = await deps.planMissing(site, start, end);

        if (missing.length > 0) {
          let client = await deps.createClient(siteId, { rateLimit: 'surface' });
          if (!client) {
            const repairedUserId = await deps.siteRepo.repairConnection(siteId);
            if (repairedUserId) {
              client = await deps.createClient(siteId, { rateLimit: 'surface' });
            }
          }
          if (!client) {
            const paused = await deps.onboardingRepo.pauseForAuth(siteId, lockId, 'reconnect_tesla');
            return {
              outcome: 'paused',
              reason: 'reconnect_tesla',
              onboarding: paused ?? claimed,
              layout,
            };
          }

          const fillResult = deps.ensureDataForRange
            ? await deps.ensureDataForRange(client, siteId, start, end)
            : await new Importer(client).ensureDataForRange(siteId, start, end, undefined, FILL_BUDGET);

          if (!fillResult.complete) {
            failures += 1;
            const retry = incompleteSlice(deps.now(), failures, fillResult.totalWindows);
            const onboarding = await saveRetry(retry?.reason ?? null, retry?.until ?? null);
            if (retry) return { outcome: 'waiting', ...retry, onboarding, layout };
            return { outcome: 'partial', onboarding, layout };
          }
        }

        nextOldestChecked = fromDay;
        failures = 0;

        // After a fetch, defer any further planning to the next leased step.
        const target = missing.length ? null : range.archiveTarget(fromDay, layout);
        if (target) {
          const archiveStart = parseSiteLocalDateToMidnight(target, timeZone);
          const gaps = await deps.planMissing(site, archiveStart, start);
          nextOldestChecked = storedThrough(target, fromDay, gaps, date => formatSiteDate(date, timeZone));
        }
      }
    }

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
      failures,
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
      return {
        outcome: 'rate_limited',
        retryAfterSeconds: Math.max(Math.ceil((error.retryAt.getTime() - currentNow.getTime()) / 1000), 1),
        retryAt: error.retryAt,
        onboarding,
        layout,
      };
    }

    if (error instanceof TeslaRefreshBackoffError) {
      const retryAt = new Date(error.retryAfter);
      const onboarding = await saveRetry('retrying', retryAt);
      return {
        outcome: 'waiting',
        until: retryAt,
        reason: 'retrying',
        onboarding,
        layout,
      };
    }

    if (isTeslaAuthError(error) || isTeslaConnectionRequired(error)) {
      await deps.siteRepo.repairConnection(siteId);
      const paused = await deps.onboardingRepo.pauseForAuth(siteId, lockId, 'reconnect_tesla');
      return {
        outcome: 'paused',
        reason: 'reconnect_tesla',
        onboarding: paused ?? claimed,
        layout,
      };
    }

    failures += 1;
    const retryAt = retryTime(currentNow, failures);
    logEvent('warn', 'solar.onboarding.step.error', {
      siteId,
      failures,
      errorMessage: error instanceof Error ? error.message : String(error),
    });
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

export async function onboardSitesHistory(options: {
  maxTimeMs?: number;
  maxSites?: number;
  deps?: OnboardingServiceDeps;
} = {}): Promise<OnboardSitesResult> {
  const deps = options.deps ?? {};
  const maxTimeMs = options.maxTimeMs ?? CRON_MAX_TIME_MS;
  const maxSites = options.maxSites ?? CRON_MAX_SITES;
  const clock = deps.clock ?? Date.now;
  const stepDeps = resolveStepDeps(deps);
  const { onboardingRepo, solarLayoutRepo, siteRepo } = stepDeps;
  const lockId = (deps.lockIdFactory ?? randomUUID)();

  const startedAt = clock();
  const claimedRows = await onboardingRepo.claimNextDue(lockId, DEFAULT_CRON_LEASE_SECONDS, maxSites);
  const result: OnboardSitesResult = {
    checked: claimedRows.length,
    sites: [],
  };

  const rateLimitedUsers = new Set<string>();

  for (const row of claimedRows) {
    if (clock() - startedAt >= maxTimeMs) {
      result.stopped = 'time-budget';
      break;
    }
    if (rateLimitedUsers.has(row.connectionUserId)) {
      continue;
    }

    const site = await siteRepo.getSite(row.siteId);
    if (!site || !site.timezone) {
      result.sites.push({ siteId: row.siteId, outcome: 'unavailable' });
      continue;
    }
    const layout = await solarLayoutRepo.getBySiteId(row.siteId);
    const stepOutcome = await executeClaimedStep({
      site,
      claimed: row,
      layout,
      lockId,
      timeZone: site.timezone,
      connectionUserId: row.connectionUserId,
      deps: stepDeps,
    });
    result.sites.push({ siteId: row.siteId, outcome: stepOutcome.outcome });
    if (stepOutcome.outcome === 'rate_limited') {
      rateLimitedUsers.add(row.connectionUserId);
    }
  }

  return result;
}
