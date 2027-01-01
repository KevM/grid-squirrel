export interface SolarLayoutSample {
    /** UTC epoch seconds. */
    timestampSec: number;
    solarWh: number;
}

export interface SolarLayoutDetectInput {
    samples: SolarLayoutSample[];
    latitude: number;
    longitude: number;
    timeZone: string;
    /** Optional UTC epoch seconds recorded on `forecastLayout.detectedAt`. */
    detectedAtSec?: number;
}

export interface DetectedSolarPlane {
    azimuth: number;
    tilt: number;
    dcKwp: number;
    effectiveKw: number;
    azimuthRange90: [number, number];
    tiltRange90: [number, number];
}

export type DetectedSolarLayoutStatus = 'detected' | 'low-confidence' | 'not-enough-history' | 'failed';
export type DetectedSolarLayoutShortfall =
    | 'few-producing-days'
    | 'no-daylight-production'
    | 'few-clear-samples'
    | 'few-usable-clear-days'
    | 'no-plane-fit';

export interface DetectedSolarLayoutDTO {
    status: DetectedSolarLayoutStatus;
    confidence?: string | null;
    reasons: string[];
    planes: DetectedSolarPlane[];
    acClipKw?: number | null;
    historyDays: number;
    clearDays: number;
    firstDay?: string | null;
    lastDay?: string | null;
    shortfall?: DetectedSolarLayoutShortfall | null;
}

export interface SolarLayoutPlaneDTO {
    azimuth: number;
    tilt: number;
    dcKwp: number;
}

export interface SolarLayoutDTO {
    planes: SolarLayoutPlaneDTO[];
    acClipKw?: number | null;
    confidence: 'high' | 'medium' | 'low';
    /** UTC epoch seconds. */
    detectedAt?: number | null;
    isManual?: boolean | null;
}

export type SolarLayoutHistoryOutlook = 'usable' | 'moreHistoryMayHelp' | 'needsOtherAction';

export interface SolarLayoutDetectOutput {
    result: DetectedSolarLayoutDTO;
    forecastLayout?: SolarLayoutDTO | null;
    historyOutlook: SolarLayoutHistoryOutlook;
}

export interface SolarLayoutReadinessInput {
    samples: SolarLayoutSample[];
    latitude: number;
    longitude: number;
    timeZone: string;
}

export type SolarDayType = 'clear' | 'cloudy' | 'none';

export interface SolarDayClassificationOutput {
    days: Record<string, SolarDayType>;
    clearDays: number;
    producingDays: number;
}

export type SiteHistoryTarget = 'clear15' | 'clear40' | 'producing180';

export type SiteHistoryFinishReason =
    | 'layoutFound'
    | 'layoutAlreadyUsable'
    | 'reachedHistoryStart'
    | 'reachedOneYear'
    | 'noSolarProduction'
    | 'locationNeeded'
    | 'detectorNeedsOtherAction'
    | 'historyUnavailable';

export interface SiteHistoryCheckpointEvalInput {
    checkedDays: number;
    sortedCheckedDays?: number | null;
    lastAssessedCheckedDays: number;
    detectedTargets?: SiteHistoryTarget[] | null;
    clearDays: number;
    producingDays: number;
    hasLocation: boolean;
    layoutConfidence?: 'high' | 'medium' | null;
    lastDetectionResult?: DetectedSolarLayoutDTO | null;
    atBound: boolean;
    recentDays: number;
    initialCheckpointDays: number;
}

export interface SiteHistoryCheckpointEvalOutput {
    sortDue: boolean;
    detectionDue: boolean;
    reachedTargets: SiteHistoryTarget[];
    finishReason: SiteHistoryFinishReason | null;
}

export interface DayLedgerEncoded {
    firstDay: string | null;
    types: string;
}

export type LocationSource = 'estimated' | 'device' | 'searched' | 'map';
export type SolarLayoutRowStatus = 'pending' | 'detected' | 'not-enough-history' | 'low-confidence' | 'failed';

export interface ManualSolarFace {
  id?: string;
  label?: string;
  panelCount: number;
  panelWatts: number;
  azimuthDegrees?: number;
  tiltDegrees?: number;
}

export interface ManualSolarSystem {
  id?: string;
  label?: string;
  installMonth?: number;
  installYear?: number;
  inverterAcKw?: number;
  faces: ManualSolarFace[];
}

export interface ManualSolarLayout {
  systems: ManualSolarSystem[];
}

export interface SiteSolarLayoutRow {
  siteId: string;
  latitude: number | null;
  longitude: number | null;
  locationSource: LocationSource | null;
  locationSetAt: Date | null;
  result: DetectedSolarLayoutDTO | null;
  status: SolarLayoutRowStatus;
  detectedAt: Date | null;
  attemptedAt: Date | null;
  detectorVersion: number | null;
  resultLatitude: number | null;
  resultLongitude: number | null;
  resultLocationSource: LocationSource | null;
  manualLayout: ManualSolarLayout | null;
  manualSetAt: Date | null;
  revealOwed: boolean;
  lastForecastRequestedAt?: Date | null;
  updatedAt: Date;
}
