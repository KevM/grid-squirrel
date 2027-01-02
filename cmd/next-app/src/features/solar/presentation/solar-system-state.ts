import type { SiteHistoryOnboardingRow } from '../contracts/history-onboarding';
import type { SiteSolarLayoutRow } from '../contracts/layout';
import { isUsableDetectedResult } from '../domain/effective-layout';
import { hasUsableLocation, isOnboardingActive } from '../domain/onboarding-state';

export type SolarSystemPhase =
  | 'loading'
  | 'waiting'
  | 'needsLocation'
  | 'needsReconnect'
  | 'foundImproving'
  | 'foundFinal'
  | 'unavailable';

export type SolarSystemAction = 'addLocation' | 'reconnectTesla' | 'useExactLocation';

export type SolarSystemBannerMode = 'loading' | 'needsLocation' | 'found';

function resolvePhase(params: {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  hasUsableDetected: boolean;
  isActive: boolean;
  hasLocation: boolean;
  waitingUntil: Date | null;
  now: Date;
}): SolarSystemPhase {
  const { onboarding, solarLayout, hasUsableDetected, isActive, hasLocation, waitingUntil, now } = params;
  if (onboarding?.status === 'paused') return 'needsReconnect';

  if (hasUsableDetected) {
    const confidence = solarLayout?.result?.confidence;
    return confidence === 'high' || !isActive ? 'foundFinal' : 'foundImproving';
  }

  if (onboarding?.status === 'finished' && onboarding.finishReason === 'history_unavailable') {
    return 'unavailable';
  }

  if (!hasLocation) return 'needsLocation';

  if (
    !onboarding ||
    isActive ||
    (onboarding.status === 'finished' && onboarding.finishReason === 'location_needed')
  ) {
    return waitingUntil && waitingUntil > now ? 'waiting' : 'loading';
  }

  return 'unavailable';
}

export function solarSystemState(
  onboarding: SiteHistoryOnboardingRow | null,
  solarLayout: SiteSolarLayoutRow | null,
  userRetryAfter: Date | null,
  now: Date,
) {
  const hasManualLayout = Boolean(solarLayout?.manualLayout && solarLayout.manualLayout.systems.length > 0);
  const hasUsableDetected = isUsableDetectedResult(solarLayout?.result ?? null);
  const revealOwed = Boolean(solarLayout?.revealOwed && hasUsableDetected);

  const nextAttempt = onboarding?.nextAttemptAt ?? null;
  const waitingUntil =
    userRetryAfter && nextAttempt
      ? userRetryAfter > nextAttempt
        ? userRetryAfter
        : nextAttempt
      : userRetryAfter ?? nextAttempt;

  const hasLocation = hasUsableLocation(solarLayout);
  const isActive = isOnboardingActive(onboarding?.status);
  const phase = resolvePhase({
    isActive,
    hasLocation,
    onboarding,
    solarLayout,
    hasUsableDetected,
    waitingUntil,
    now,
  });

  let action: SolarSystemAction | null = null;
  if (phase === 'needsLocation') {
    action = 'addLocation';
  } else if (phase === 'needsReconnect' && onboarding?.pauseReason === 'reconnect_tesla') {
    action = 'reconnectTesla';
  } else if (phase === 'unavailable' && solarLayout?.locationSource === 'estimated') {
    action = 'useExactLocation';
  }

  const showsForPhase =
    phase === 'loading' || phase === 'waiting'
      ? isActive
      : phase === 'needsLocation'
        ? onboarding !== null
        : false;
  const showsBanner = showsForPhase || revealOwed;

  const bannerMode: SolarSystemBannerMode = revealOwed
    ? 'found'
    : phase === 'needsLocation'
      ? 'needsLocation'
      : 'loading';

  return {
    phase, action, showsBanner, bannerMode, hasLocation, hasManualLayout, revealOwed,
    isOnboardingActive: isActive, waitingUntil,
  };
}
