import type { SiteHistoryOnboardingRow, StoredHistorySummary } from '@/features/solar/contracts/history-onboarding';
import type { SiteSolarLayoutRow, SolarDayType } from '../contracts/layout';
import { readStoredDayLedger } from '../domain/day-ledger';
import {
  isUsableDetectedResult, largestDetectedPlane, resolveEffectiveSolarLayout, type EffectiveSolarLayout,
} from '../domain/effective-layout';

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

export interface SolarSystemDayItem {
  day: string;
  type: SolarDayType | null;
}

export interface SolarSystemPresentation {
  phase: SolarSystemPhase;
  rowValue: string;
  statusLine: string;
  countsText: string;
  action: SolarSystemAction | null;
  showsBanner: boolean;
  bannerMode: SolarSystemBannerMode;
  bannerTitle: string;
  bannerDetailText: string;
  downloadedDays: number;
  checkedDays: number;
  historyRangeText: string;
  isOnboardingActive: boolean;
  producingDays: number;
  clearDays: number;
  days: SolarSystemDayItem[];
  hasLocation: boolean;
  hasManualLayout: boolean;
  hasUsableLayout: boolean;
  revealOwed: boolean;
  /** ISO time the account's Tesla history requests resume, or null. */
  teslaRetryAfter: string | null;
  effectiveLayout: EffectiveSolarLayout | null;
  wedgeAzimuthRange90: [number, number] | null;
}

const COMPASS_ABBREVIATIONS = [
  'N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE',
  'S', 'SSW', 'SW', 'WSW', 'W', 'WNW', 'NW', 'NNW',
] as const;

const COMPASS_NAMES = [
  'north', 'north-northeast', 'northeast', 'east-northeast', 'east', 'east-southeast', 'southeast',
  'south-southeast', 'south', 'south-southwest', 'southwest', 'west-southwest', 'west', 'west-northwest',
  'northwest', 'north-northwest',
] as const;

function compassIndex(azimuth: number): number {
  const normalized = ((azimuth % 360) + 360) % 360;
  return Math.round(normalized / 22.5) % 16;
}

export const SolarSystemCompass = {
  abbreviation(azimuth: number): string {
    return COMPASS_ABBREVIATIONS[compassIndex(azimuth)];
  },
  name(azimuth: number): string {
    return COMPASS_NAMES[compassIndex(azimuth)];
  },
};

export function formatDaysCount(count: number): string {
  return count === 1 ? '1 day' : `${count.toLocaleString('en-US')} days`;
}

/**
 * Whether a stored detection can drive the forecast and the reveal. One rule for
 * the presentation, the forecast and the detection savers: status `detected`,
 * confidence `high` or `medium`, at least one plane. Lives here, not in the repo,
 * so client components can import this module without pulling in the database.
 */
function formatWaitTime(target: Date, now: Date, timeZone: string): string {
  const sameDay =
    target.toLocaleDateString('en-CA', { timeZone }) === now.toLocaleDateString('en-CA', { timeZone });
  if (sameDay) {
    return target.toLocaleTimeString('en-US', { timeZone, hour: 'numeric', minute: '2-digit' });
  }
  return target.toLocaleString('en-US', {
    timeZone,
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

function buildCountsText(downloadedDays: number, producingDays: number, clearDays: number): string {
  if (downloadedDays <= 0) return '';
  const downloaded = `${formatDaysCount(downloadedDays)} downloaded`;
  return producingDays > 0 ? `${downloaded}, ${clearDays.toLocaleString('en-US')} clear` : downloaded;
}

function resolvePhase(params: {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  hasUsableDetected: boolean;
  waitingUntil: Date | null;
  now: Date;
}): SolarSystemPhase {
  const { onboarding, solarLayout, hasUsableDetected, waitingUntil, now } = params;
  if (onboarding?.status === 'paused') return 'needsReconnect';

  const isActive = onboarding?.status === 'active' || onboarding?.status === 'running';
  if (hasUsableDetected) {
    const confidence = solarLayout?.result?.confidence;
    return confidence === 'high' || !isActive ? 'foundFinal' : 'foundImproving';
  }

  if (onboarding?.status === 'finished' && onboarding.finishReason === 'history_unavailable') {
    return 'unavailable';
  }

  const hasLocation = solarLayout?.latitude !== null && solarLayout?.longitude !== null && solarLayout != null;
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

function parseIsoDayUtc(day: string | null | undefined): number | null {
  if (!day) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return null;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function formatHistoryDate(day: string, includeYear: boolean): string {
  const ms = parseIsoDayUtc(day);
  if (ms === null) return day;
  return new Date(ms).toLocaleDateString('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: 'numeric',
    ...(includeYear ? { year: 'numeric' } : {}),
  });
}

function buildHistoryRangeText(earliestDay: string | null, latestDay: string | null): string {
  if (!earliestDay || !latestDay) return '';
  if (earliestDay === latestDay) return formatHistoryDate(earliestDay, true);
  const sameYear = earliestDay.slice(0, 4) === latestDay.slice(0, 4);
  return `${formatHistoryDate(earliestDay, !sameYear)} – ${formatHistoryDate(latestDay, true)}`;
}

function computeCheckedDays(onboarding: SiteHistoryOnboardingRow | null): number {
  if (!onboarding) return 0;
  const startMs = parseIsoDayUtc(onboarding.oldestChecked);
  const endMs = parseIsoDayUtc(onboarding.checkedUntil);
  if (startMs === null || endMs === null || endMs <= startMs) return 0;
  return Math.round((endMs - startMs) / 86_400_000);
}

export function buildSolarSystemPresentation(params: {
  onboarding: SiteHistoryOnboardingRow | null;
  solarLayout: SiteSolarLayoutRow | null;
  storedHistory?: StoredHistorySummary | null;
  userRetryAfter?: Date | null;
  now?: Date;
  timeZone?: string;
}): SolarSystemPresentation {
  const { onboarding, solarLayout, storedHistory } = params;
  const now = params.now ?? new Date();
  const timeZone = params.timeZone ?? 'UTC';
  const userRetryAfter = params.userRetryAfter ?? null;

  const ledgerMap = onboarding
    ? readStoredDayLedger(onboarding.dayLedgerFirstDay, onboarding.dayLedgerTypes)
    : {};
  const days: SolarSystemDayItem[] = Object.keys(ledgerMap)
    .sort()
    .map(day => ({ day, type: ledgerMap[day] ?? null }));

  const downloadedDays = Math.max(storedHistory?.storedDays ?? 0, onboarding?.daysWithData ?? 0, days.length);
  const checkedDays = computeCheckedDays(onboarding);
  const earliestDay = storedHistory?.earliestDay ?? days[0]?.day ?? null;
  const latestDay = storedHistory?.latestDay ?? days[days.length - 1]?.day ?? null;
  const historyRangeText = buildHistoryRangeText(earliestDay, latestDay);
  const producingDays = onboarding?.producingDays ?? days.filter(d => d.type === 'clear' || d.type === 'cloudy').length;
  const clearDays = onboarding?.clearDays ?? days.filter(d => d.type === 'clear').length;
  const countsText = buildCountsText(downloadedDays, producingDays, clearDays);

  const hasManualLayout = Boolean(solarLayout?.manualLayout && solarLayout.manualLayout.systems.length > 0);
  const hasUsableDetected = isUsableDetectedResult(solarLayout?.result ?? null);
  const effectiveLayout = resolveEffectiveSolarLayout(solarLayout);
  const hasLocation = solarLayout?.latitude !== null && solarLayout?.longitude !== null && solarLayout != null;
  const revealOwed = Boolean(solarLayout?.revealOwed && hasUsableDetected);

  const nextAttempt = onboarding?.nextAttemptAt ?? null;
  const waitingUntil =
    userRetryAfter && nextAttempt
      ? userRetryAfter > nextAttempt
        ? userRetryAfter
        : nextAttempt
      : userRetryAfter ?? nextAttempt;

  const phase = resolvePhase({
    onboarding,
    solarLayout,
    hasUsableDetected,
    waitingUntil,
    now,
  });

  let rowValue: string;
  let statusLine: string;

  switch (phase) {
    case 'loading':
      rowValue = 'Loading';
      statusLine = !onboarding && !countsText ? 'Starts soon' : countsText;
      break;
    case 'waiting': {
      const until = waitingUntil ?? now;
      const isTesla = (userRetryAfter !== null && userRetryAfter > now) || onboarding?.waitReason === 'tesla_limited';
      const prefix = isTesla ? 'Tesla is limiting requests. ' : '';
      rowValue = 'Waiting';
      statusLine = `${prefix}Continues after ${formatWaitTime(until, now, timeZone)}.`;
      break;
    }
    case 'needsLocation':
      rowValue = 'Needs Location';
      statusLine = 'Add your location to find your solar system';
      break;
    case 'needsReconnect':
      rowValue = 'Paused';
      statusLine =
        onboarding?.pauseReason === 'sign_in'
          ? 'Sign in again to keep loading history'
          : 'Reconnect Tesla to keep loading history';
      break;
    case 'foundImproving':
      rowValue = 'Improving';
      statusLine = '';
      break;
    case 'foundFinal':
      rowValue = 'Found';
      statusLine = '';
      break;
    case 'unavailable':
      switch (onboarding?.finishReason) {
        case 'history_unavailable':
          rowValue = 'Unavailable';
          statusLine = 'History isn’t available for this site yet';
          break;
        case 'no_solar_production':
          rowValue = 'Not Found';
          statusLine = 'No solar production found';
          break;
        case 'detector_needs_other_action':
          rowValue = 'Not Found';
          statusLine = 'Couldn’t find a layout from this history';
          break;
        default:
          rowValue = 'Not Found';
          statusLine = 'Not enough clear days to find a layout yet';
          break;
      }
      break;
  }

  if (hasManualLayout) {
    rowValue = 'Configured';
  }

  let action: SolarSystemAction | null = null;
  if (phase === 'needsLocation') {
    action = 'addLocation';
  } else if (phase === 'needsReconnect' && onboarding?.pauseReason === 'reconnect_tesla') {
    action = 'reconnectTesla';
  } else if (phase === 'unavailable' && solarLayout?.locationSource === 'estimated') {
    action = 'useExactLocation';
  }

  const isActive = onboarding?.status === 'active' || onboarding?.status === 'running';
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

  let bannerDetailText = '';
  if (bannerMode === 'found' && effectiveLayout) {
    const main = effectiveLayout.planes.reduce(
      (best, plane) => (plane.dcKwp > best.dcKwp ? plane : best),
      effectiveLayout.planes[0],
    );
    bannerDetailText = `${effectiveLayout.totalDcKwp.toFixed(1)} kW · facing ${SolarSystemCompass.name(main.azimuth)}`;
  }

  const largest = largestDetectedPlane(solarLayout?.result ?? null);
  const wedgeAzimuthRange90 = largest?.azimuthRange90 ?? onboarding?.checkpointAzimuthRange90 ?? null;

  return {
    phase,
    rowValue,
    statusLine,
    countsText,
    action,
    showsBanner,
    bannerMode,
    bannerTitle: 'Found your solar system',
    bannerDetailText,
    downloadedDays,
    checkedDays,
    historyRangeText,
    isOnboardingActive: isActive,
    producingDays,
    clearDays,
    days,
    hasLocation,
    hasManualLayout,
    hasUsableLayout: Boolean(effectiveLayout),
    revealOwed,
    teslaRetryAfter: userRetryAfter ? userRetryAfter.toISOString() : null,
    effectiveLayout,
    wedgeAzimuthRange90,
  };
}
