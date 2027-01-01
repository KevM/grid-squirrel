import type { OnboardingFinishReason, SiteHistoryOnboardingRow } from '@/lib/history-onboarding-repo';
import type { readSolarHistoryDays } from '@/lib/history-day-reads';
import type { SolarLayoutRepo } from './solar-layout-repo';
import type { SiteSolarLayoutRow } from '@/features/solar/contracts/layout';
import type { classifySolarDaysWasm, detectSolarLayoutWasm, evaluateHistoryCheckpointWasm } from '@/features/solar/server/solar-layout-wasm';
import { encodeDayLedger } from '@/features/solar/domain/day-ledger';
import type { SiteHistoryFinishReason, SolarLayoutSample } from '@/features/solar/contracts/layout';
import { isUsableDetectedResult } from '@/features/solar/domain/effective-layout';

export const RECENT_DAYS = 14;
export const INITIAL_CHECKPOINT_DAYS = 90;
export const COARSE_CHECKPOINTS = [60, 90, 180, 365] as const;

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

export function hasUsableLocation(layout: SiteSolarLayoutRow | null): layout is SiteSolarLayoutRow & {
  latitude: number;
  longitude: number;
} {
  return layout !== null && layout.latitude !== null && layout.longitude !== null;
}

export function hasHighConfidenceLayout(layout: SiteSolarLayoutRow | null): boolean {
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

// These fields move together. A partial import must preserve the prior assessment.
export function priorAssessment(claimed: SiteHistoryOnboardingRow) {
  return {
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
  };
}

export async function assessHistoryCheckpoint(input: {
  siteId: string;
  timeZone: string;
  layout: SiteSolarLayoutRow | null;
  claimed: SiteHistoryOnboardingRow;
  checkedDays: number;
  atBound: boolean;
  historyStartDay: string | null;
  oneYearBound: string;
  readCheckpointDays: () => ReturnType<typeof readSolarHistoryDays>;
  deps: {
    now: () => Date;
    classifyDays: typeof classifySolarDaysWasm;
    evaluateCheckpoint: typeof evaluateHistoryCheckpointWasm;
    detectLayout: typeof detectSolarLayoutWasm;
    solarLayoutRepo: Pick<SolarLayoutRepo, 'saveDetectionResult' | 'saveDetectionFailure'>;
  };
}) {
  const { siteId, timeZone, claimed, checkedDays, atBound, historyStartDay, oneYearBound, readCheckpointDays, deps } = input;
  let { layout } = input;
  const assessment = priorAssessment(claimed);
  let finishReason: OnboardingFinishReason | null = null;
  const highLayout = hasHighConfidenceLayout(layout);
  const readyCoords = hasUsableLocation(layout)
    ? { latitude: layout.latitude, longitude: layout.longitude, locationSource: layout.locationSource }
    : null;

  const complete = highLayout && (checkedDays >= RECENT_DAYS || atBound);
  const missingLocation = !readyCoords && (checkedDays >= INITIAL_CHECKPOINT_DAYS || atBound);
  const detectionCheckpoint = readyCoords && isCoarseCheckpointCrossed(claimed.sortedCheckedDays, checkedDays, atBound);
  if (!complete && !missingLocation && !detectionCheckpoint) {
    return { assessment, layout, finishReason };
  }

  const solarDays = await readCheckpointDays();
  if (complete) {
    finishReason = claimed.lastAssessedCheckedDays === 0 ? 'layout_already_usable' : 'layout_found';
  }
  if (!readyCoords) {
    finishReason ??= 'location_needed';
    return { assessment, layout, finishReason };
  }

  const samples = toWasmSamples(solarDays);
  const classified = await deps.classifyDays({
    samples,
    latitude: readyCoords.latitude,
    longitude: readyCoords.longitude,
    timeZone,
  });
  const encoded = encodeDayLedger(classified.days);
  Object.assign(assessment, {
    dayLedgerFirstDay: encoded.firstDay,
    dayLedgerTypes: encoded.types,
    sortedCheckedDays: checkedDays,
    producingDays: classified.producingDays,
    clearDays: classified.clearDays,
    checkpointRanAt: deps.now(),
  } satisfies Partial<typeof assessment>);
  if (complete) return { assessment, layout, finishReason };

  const evaluation = {
    checkedDays,
    sortedCheckedDays: checkedDays,
    clearDays: classified.clearDays,
    producingDays: classified.producingDays,
    hasLocation: true,
    atBound,
    recentDays: RECENT_DAYS,
    initialCheckpointDays: INITIAL_CHECKPOINT_DAYS,
  };
  const preEval = await deps.evaluateCheckpoint({
    ...evaluation,
    lastAssessedCheckedDays: assessment.lastAssessedCheckedDays,
    detectedTargets: assessment.detectedTargets,
    layoutConfidence:
      layout?.result?.confidence === 'high' || layout?.result?.confidence === 'medium'
        ? layout.result.confidence
        : null,
    lastDetectionResult: layout?.result ?? null,
  });

  const shouldDetect =
    preEval.detectionDue ||
    (atBound && classified.producingDays >= 7 && checkedDays > assessment.lastAssessedCheckedDays);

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

    assessment.lastAssessedCheckedDays = checkedDays;
    assessment.detectedTargets = preEval.reachedTargets;
    assessment.lastOutlook = detectOut.historyOutlook;
    const largest = detectOut.result.planes.reduce<(typeof detectOut.result.planes)[number] | null>(
      (best, plane) => (!best || plane.effectiveKw > best.effectiveKw ? plane : best),
      null,
    );
    if (largest) {
      assessment.checkpointAzimuthRange90 = largest.azimuthRange90;
    }

    // A save never downgrades a usable result, so judge the row it kept.
    const keptResult = layout?.result ?? null;
    const kept = isUsableDetectedResult(keptResult) ? keptResult : null;
    const postEval = await deps.evaluateCheckpoint({
      ...evaluation,
      lastAssessedCheckedDays: assessment.lastAssessedCheckedDays,
      detectedTargets: assessment.detectedTargets,
      layoutConfidence: kept
        ? kept.confidence === 'high'
          ? 'high'
          : 'medium'
        : detectOut.forecastLayout?.confidence === 'high' ||
            detectOut.forecastLayout?.confidence === 'medium'
          ? detectOut.forecastLayout.confidence
          : null,
      lastDetectionResult: kept ?? detectOut.result,
    });
    finishReason = mapFinishReason(postEval.finishReason);
  } else {
    finishReason = mapFinishReason(preEval.finishReason);
  }

  if (!finishReason && !atBound && checkedDays >= INITIAL_CHECKPOINT_DAYS && classified.producingDays === 0) {
    finishReason = 'no_solar_production';
  }
  if (!finishReason && atBound) {
    finishReason = historyStartDay && historyStartDay >= oneYearBound
      ? 'reached_history_start'
      : 'reached_one_year';
  }
  return { assessment, layout, finishReason };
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
