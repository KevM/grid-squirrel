import { incompleteSlice, retryTime } from '../domain/onboarding-retry';
import { siteHistoryStart } from '@/lib/site-history-start';
import { randomUUID } from 'node:crypto';
import { Temporal } from '@js-temporal/polyfill';
import { formatSiteDate, parseSiteLocalDateToMidnight } from '@/lib/date-utils';
import {
  HistoryOnboardingRepo,
  type OnboardingFinishReason,
  type OnboardingPauseReason,
  type OnboardingWaitReason,
  type SiteHistoryOnboardingRow,
} from '@/lib/history-onboarding-repo';
import { Importer, planMissingWindows } from '@/lib/importer';
import { logEvent } from '@/lib/observability';
import { readSolarHistoryDays } from '@/lib/history-day-reads';
import { SiteRepo } from '@/lib/site-repo';
import { SolarLayoutRepo } from '@/features/solar/server/solar-layout-repo';
import type { SiteSolarLayoutRow } from '@/features/solar/contracts/layout';
import { classifySolarDaysWasm, detectSolarLayoutWasm, evaluateHistoryCheckpointWasm } from '@/features/solar/server/solar-layout-wasm';
import { encodeDayLedger } from '@/features/solar/domain/day-ledger';
import type { SiteHistoryFinishReason, SolarLayoutSample } from '@/features/solar/contracts/layout';
import { isUsableDetectedResult } from '@/features/solar/domain/effective-layout';
import { isTeslaAuthError, TeslaRateLimitError } from '@/lib/tesla-client';
import { createTeslaClientForSite } from '@/lib/tesla-client-factory';
import { isTeslaConnectionRequired, TeslaRefreshBackoffError } from '@/lib/tesla-refresh-outcome';

export const SLICE_DAYS = 3;
export const RECENT_DAYS = 14;
export const INITIAL_CHECKPOINT_DAYS = 90;
export const MAX_DAYS_BACK = 365;
export const FILL_BUDGET = { maxWindows: 3, maxTimeMs: 15_000 } as const;
export const COARSE_CHECKPOINTS = [60, 90, 180, 365] as const;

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

function addDaysToDayString(day: string, delta: number): string {
  return Temporal.PlainDate.from(day).add({ days: delta }).toString();
}

function daysBetween(fromDay: string, toDay: string): number {
  const from = Temporal.PlainDate.from(fromDay);
  const to = Temporal.PlainDate.from(toDay);
  return from.until(to, { largestUnit: 'days' }).days;
}

function mapFinishReason(reason: SiteHistoryFinishReason | null): OnboardingFinishReason | null {
  switch (reason) {
    case 'layoutFound':
      return 'layout_found';
    case 'layoutAlreadyUsable':
      return 'layout_already_usable';
    case 'reachedHistoryStart':
      return 'reached_history_start';
    case 'reachedOneYear':
      return 'reached_one_year';
    case 'noSolarProduction':
      return 'no_solar_production';
    case 'locationNeeded':
      return 'location_needed';
    case 'detectorNeedsOtherAction':
      return 'detector_needs_other_action';
    case 'historyUnavailable':
      return 'history_unavailable';
    default:
      return null;
  }
}

function hasUsableLocation(layout: SiteSolarLayoutRow | null): layout is SiteSolarLayoutRow & {
  latitude: number;
  longitude: number;
} {
  return layout !== null && layout.latitude !== null && layout.longitude !== null;
}

function hasHighConfidenceLayout(layout: SiteSolarLayoutRow | null): boolean {
  return layout?.result?.status === 'detected' && layout.result.confidence === 'high';
}

function isCoarseCheckpointCrossed(
  prevSortedDays: number | null,
  checkedDays: number,
  atBound: boolean,
): boolean {
  if (atBound) return true;
  const prev = prevSortedDays ?? 0;
  return COARSE_CHECKPOINTS.some(checkpoint => prev < checkpoint && checkedDays >= checkpoint);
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

  const oneYearBound = addDaysToDayString(claimed.checkedUntil, -MAX_DAYS_BACK);
  let historyStartDay = claimed.historyStart;

  const effectiveBound =
    historyStartDay && historyStartDay > oneYearBound ? historyStartDay : oneYearBound;

  let nextOldestChecked = claimed.oldestChecked;
  let failures = claimed.failures;
  let daysWithData = claimed.daysWithData;

  // A retry can retain imported days, but it must never replace the last completed assessment.
  async function saveRetry(waitReason: OnboardingWaitReason | null, nextAttemptAt: Date | null) {
    const saved = await deps.onboardingRepo.saveProgress(siteId, lockId, {
      status: 'active', oldestChecked: nextOldestChecked, historyStart: historyStartDay,
      lastAssessedCheckedDays: claimed.lastAssessedCheckedDays,
      detectedTargets: claimed.detectedTargets,
      sortedCheckedDays: claimed.sortedCheckedDays,
      producingDays: claimed.producingDays,
      clearDays: claimed.clearDays,
      lastOutlook: claimed.lastOutlook,
      dayLedgerFirstDay: claimed.dayLedgerFirstDay,
      dayLedgerTypes: claimed.dayLedgerTypes,
      checkpointRanAt: claimed.checkpointRanAt,
      checkpointAzimuthRange90: claimed.checkpointAzimuthRange90,
      daysWithData, failures, nextAttemptAt, waitReason,
    });
    return saved ?? claimed;
  }

  try {
    if (claimed.oldestChecked > effectiveBound) {
      const boundaryDate = await deps.siteRepo.getHistoryBackfillFrom(siteId);
      historyStartDay = siteHistoryStart(site.installed, boundaryDate, timeZone).toString();

      const updatedBound = historyStartDay > oneYearBound ? historyStartDay : oneYearBound;
      const earliest = addDaysToDayString(claimed.oldestChecked, -SLICE_DAYS);
      const fromDay = earliest > updatedBound ? earliest : updatedBound;

      if (fromDay < claimed.oldestChecked) {
        let fetchedFromTesla = false;
        if (claimed.oldestChecked > historyStartDay) {
          const importFromDay = fromDay < historyStartDay ? historyStartDay : fromDay;
          const start = parseSiteLocalDateToMidnight(importFromDay, timeZone);
          const end = parseSiteLocalDateToMidnight(claimed.oldestChecked, timeZone);
          const missing = await deps.planMissing(site, start, end);

          if (missing.length > 0) {
            fetchedFromTesla = true;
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
        }

        nextOldestChecked = fromDay;
        failures = 0;

        // Fast-forward through consecutive already-stored days (0 Tesla fetches) up to the
        // next coarse checkpoint so sites with existing EnergyDayArchive history detect immediately.
        const currentChecked = daysBetween(nextOldestChecked, claimed.checkedUntil);
        const nextCheckpointDays = hasHighConfidenceLayout(layout)
          ? RECENT_DAYS
          : !hasUsableLocation(layout)
            ? INITIAL_CHECKPOINT_DAYS
            : (COARSE_CHECKPOINTS.find(cp => cp > currentChecked) ?? MAX_DAYS_BACK);
        const checkpointDay = addDaysToDayString(claimed.checkedUntil, -nextCheckpointDays);
        const fastForwardTarget = checkpointDay > updatedBound ? checkpointDay : updatedBound;

        if (!fetchedFromTesla && fastForwardTarget < nextOldestChecked && nextOldestChecked > historyStartDay) {
          const ffFromDay = fastForwardTarget < historyStartDay ? historyStartDay : fastForwardTarget;
          const ffStart = parseSiteLocalDateToMidnight(ffFromDay, timeZone);
          const ffEnd = parseSiteLocalDateToMidnight(nextOldestChecked, timeZone);
          const ffMissing = await deps.planMissing(site, ffStart, ffEnd);
          if (ffMissing.length === 0) {
            nextOldestChecked = fastForwardTarget;
          } else {
            // Skip any stored days strictly newer than the newest missing window.
            const newestMissingEnd = ffMissing.reduce(
              (latest, win) => (win.end > latest ? win.end : latest),
              ffMissing[0].end,
            );
            const newestMissingEndDay = formatSiteDate(newestMissingEnd, timeZone);
            if (newestMissingEndDay < nextOldestChecked && newestMissingEndDay >= fastForwardTarget) {
              nextOldestChecked = newestMissingEndDay;
            }
          }
        }
      }
    }

    const checkedDays = daysBetween(nextOldestChecked, claimed.checkedUntil);
    const finalBound =
      historyStartDay && historyStartDay > oneYearBound ? historyStartDay : oneYearBound;
    const atBound = nextOldestChecked <= finalBound;
    const highLayout = hasHighConfidenceLayout(layout);
    const readyCoords = hasUsableLocation(layout)
      ? { latitude: layout.latitude, longitude: layout.longitude, locationSource: layout.locationSource }
      : null;

    let lastAssessedCheckedDays = claimed.lastAssessedCheckedDays;
    let detectedTargets = claimed.detectedTargets;
    let sortedCheckedDays = claimed.sortedCheckedDays;
    let producingDays = claimed.producingDays;
    let clearDays = claimed.clearDays;
    let lastOutlook = claimed.lastOutlook;
    let dayLedgerFirstDay = claimed.dayLedgerFirstDay;
    let dayLedgerTypes = claimed.dayLedgerTypes;
    let checkpointRanAt = claimed.checkpointRanAt;
    let checkpointAzimuthRange90 = claimed.checkpointAzimuthRange90;
    let finishReason: OnboardingFinishReason | null = null;

    async function readCheckpointDays() {
      const solarDays = await deps.readSolarDays({
        siteId, timeZone, fromDay: nextOldestChecked, endDay: claimed.checkedUntil,
      });
      daysWithData = solarDays.filter(day => day.samples.length > 0).length;
      return solarDays;
    }

    if (highLayout && (checkedDays >= RECENT_DAYS || atBound)) {
      const solarDays = await readCheckpointDays();
      if (readyCoords) {
        const samples = toWasmSamples(solarDays);
        const classified = await deps.classifyDays({
          samples,
          latitude: readyCoords.latitude,
          longitude: readyCoords.longitude,
          timeZone,
        });
        const encoded = encodeDayLedger(classified.days);
        dayLedgerFirstDay = encoded.firstDay;
        dayLedgerTypes = encoded.types;
        sortedCheckedDays = checkedDays;
        producingDays = classified.producingDays;
        clearDays = classified.clearDays;
        checkpointRanAt = deps.now();
      }
      finishReason = lastAssessedCheckedDays === 0 ? 'layout_already_usable' : 'layout_found';
    } else if (!readyCoords && (checkedDays >= INITIAL_CHECKPOINT_DAYS || atBound)) {
      await readCheckpointDays();
      finishReason = 'location_needed';
    } else if (
      readyCoords &&
      isCoarseCheckpointCrossed(claimed.sortedCheckedDays, checkedDays, atBound)
    ) {
      const solarDays = await readCheckpointDays();
      const samples = toWasmSamples(solarDays);
      const classified = await deps.classifyDays({
        samples,
        latitude: readyCoords.latitude,
        longitude: readyCoords.longitude,
        timeZone,
      });
      const encoded = encodeDayLedger(classified.days);
      dayLedgerFirstDay = encoded.firstDay;
      dayLedgerTypes = encoded.types;
      sortedCheckedDays = checkedDays;
      producingDays = classified.producingDays;
      clearDays = classified.clearDays;
      checkpointRanAt = deps.now();

      const preEval = await deps.evaluateCheckpoint({
        checkedDays,
        sortedCheckedDays: checkedDays,
        lastAssessedCheckedDays,
        detectedTargets,
        clearDays: classified.clearDays,
        producingDays: classified.producingDays,
        hasLocation: true,
        layoutConfidence:
          layout?.result?.confidence === 'high' || layout?.result?.confidence === 'medium'
            ? layout.result.confidence
            : null,
        lastDetectionResult: layout?.result ?? null,
        atBound,
        recentDays: RECENT_DAYS,
        initialCheckpointDays: INITIAL_CHECKPOINT_DAYS,
      });

      const shouldDetect =
        preEval.detectionDue ||
        (atBound && classified.producingDays >= 7 && checkedDays > lastAssessedCheckedDays);

      if (shouldDetect) {
        const currentNow = deps.now();
        const detectOut = await deps.detectLayout({
          samples,
          latitude: readyCoords.latitude,
          longitude: readyCoords.longitude,
          timeZone,
          detectedAtSec: Math.floor(currentNow.getTime() / 1000),
        });

        const expectedCoords = readyCoords;
        if (detectOut.result.status === 'detected') {
          layout = (await deps.solarLayoutRepo.saveDetectionResult(
            siteId,
            expectedCoords,
            detectOut,
            currentNow,
          )) ?? layout;
        } else {
          layout = (await deps.solarLayoutRepo.saveDetectionFailure(
            siteId,
            expectedCoords,
            detectOut.result.status,
            detectOut.result,
            currentNow,
          )) ?? layout;
        }

        lastAssessedCheckedDays = checkedDays;
        detectedTargets = preEval.reachedTargets;
        lastOutlook = detectOut.historyOutlook;
        const largest = detectOut.result.planes.reduce<(typeof detectOut.result.planes)[number] | null>(
          (best, plane) => (!best || plane.effectiveKw > best.effectiveKw ? plane : best),
          null,
        );
        if (largest) {
          checkpointAzimuthRange90 = largest.azimuthRange90;
        }

        // A save never downgrades a usable result, so judge the row it kept.
        const keptResult = layout?.result ?? null;
        const kept = isUsableDetectedResult(keptResult) ? keptResult : null;
        const postEval = await deps.evaluateCheckpoint({
          checkedDays,
          sortedCheckedDays: checkedDays,
          lastAssessedCheckedDays,
          detectedTargets,
          clearDays: classified.clearDays,
          producingDays: classified.producingDays,
          hasLocation: true,
          layoutConfidence: kept
            ? kept.confidence === 'high'
              ? 'high'
              : 'medium'
            : detectOut.forecastLayout?.confidence === 'high' ||
                detectOut.forecastLayout?.confidence === 'medium'
              ? detectOut.forecastLayout.confidence
              : null,
          lastDetectionResult: kept ?? detectOut.result,
          atBound,
          recentDays: RECENT_DAYS,
          initialCheckpointDays: INITIAL_CHECKPOINT_DAYS,
        });
        finishReason = mapFinishReason(postEval.finishReason);
      } else {
        finishReason = mapFinishReason(preEval.finishReason);
      }

      if (!finishReason && !atBound && checkedDays >= INITIAL_CHECKPOINT_DAYS && classified.producingDays === 0) {
        finishReason = 'no_solar_production';
      }
      if (!finishReason && atBound) {
        finishReason =
          historyStartDay && historyStartDay >= oneYearBound
            ? 'reached_history_start'
            : 'reached_one_year';
      }
    } else if (atBound) {
      finishReason =
        historyStartDay && historyStartDay >= oneYearBound
          ? 'reached_history_start'
          : 'reached_one_year';
    }

    const saved = await deps.onboardingRepo.saveProgress(siteId, lockId, {
      status: finishReason ? 'finished' : 'active',
      finishReason,
      oldestChecked: nextOldestChecked,
      historyStart: historyStartDay,
      lastAssessedCheckedDays,
      detectedTargets,
      sortedCheckedDays,
      producingDays,
      clearDays,
      lastOutlook,
      daysWithData,
      dayLedgerFirstDay,
      dayLedgerTypes,
      checkpointRanAt,
      checkpointAzimuthRange90,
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

function toWasmSamples(
  solarDays: Awaited<ReturnType<typeof readSolarHistoryDays>>,
): SolarLayoutSample[] {
  const samples: SolarLayoutSample[] = [];
  for (const day of solarDays) {
    for (const sample of day.samples) {
      samples.push({
        timestampSec: Math.floor(sample.timestamp.getTime() / 1000),
        solarWh: sample.solarWh,
      });
    }
  }
  return samples;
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
