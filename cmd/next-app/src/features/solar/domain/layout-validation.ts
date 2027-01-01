import { embeddedRules } from '@/lib/embedded-rules';
import artifact from '@/lib/solar-limits.generated.json';
import type {
  DetectedSolarLayoutDTO, DetectedSolarLayoutShortfall, DetectedSolarLayoutStatus, DetectedSolarPlane,
  LocationSource, ManualSolarFace, ManualSolarLayout, ManualSolarSystem,
} from '../contracts/layout';

interface ManualLimits {
  systems(value: number): number;
  faces(value: number): number;
  labelLength(value: number): number;
  month(value: number): number;
  year(value: number): number;
  inverter(value: number): number;
  panels(value: number): number;
  watts(value: number): number;
  azimuth(value: number): number;
  tilt(value: number): number;
}

let cachedLimits: ManualLimits | undefined;
function manualLimits(): ManualLimits {
  return cachedLimits ??= embeddedRules<ManualLimits>(artifact);
}

export const CURRENT_SOLAR_DETECTOR_VERSION = 2;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISO_8601_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

export class SolarLayoutValidationError extends Error {}

export function roundCoord(value: number): number {
  if (!Number.isFinite(value)) {
    throw new SolarLayoutValidationError('Coordinates must be finite numbers.');
  }
  const rounded = Math.round(value * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

export function validateCoordinates(latitude: unknown, longitude: unknown): { latitude: number; longitude: number } {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    throw new SolarLayoutValidationError('Latitude and longitude must be numbers.');
  }
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    throw new SolarLayoutValidationError('Latitude must be between -90 and 90.');
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    throw new SolarLayoutValidationError('Longitude must be between -180 and 180.');
  }
  return {
    latitude: roundCoord(latitude),
    longitude: roundCoord(longitude),
  };
}

export function validateLocationSource(source: unknown): LocationSource {
  if (source === 'estimated' || source === 'device' || source === 'searched' || source === 'map') {
    return source;
  }
  throw new SolarLayoutValidationError('Invalid location source.');
}

function cleanLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Label must be a string.');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!manualLimits().labelLength(trimmed.length)) throw new SolarLayoutValidationError('Label must be 80 characters or fewer.');
  return trimmed;
}

function cleanId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Id must be a string.');
  const lowered = value.toLowerCase();
  if (!UUID_PATTERN.test(lowered)) throw new SolarLayoutValidationError('Id must be a UUID.');
  return lowered;
}

function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SolarLayoutValidationError(message);
  }
  return value as Record<string, unknown>;
}

function finiteNumber(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new SolarLayoutValidationError(message);
  return value;
}

function nonNegativeInteger(value: unknown, message: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new SolarLayoutValidationError(message);
  }
  return value;
}

function optionalNullableString(value: unknown, message: string): string | null | undefined {
  if (value === undefined || value === null) return value;
  if (typeof value !== 'string') throw new SolarLayoutValidationError(message);
  return value;
}

function finiteRange(value: unknown, message: string): [number, number] {
  if (!Array.isArray(value) || value.length !== 2) throw new SolarLayoutValidationError(message);
  return [finiteNumber(value[0], message), finiteNumber(value[1], message)];
}

const DETECTED_STATUSES: readonly DetectedSolarLayoutStatus[] = [
  'detected',
  'low-confidence',
  'not-enough-history',
  'failed',
];

const DETECTED_SHORTFALLS: readonly DetectedSolarLayoutShortfall[] = [
  'few-producing-days',
  'no-daylight-production',
  'few-clear-samples',
  'few-usable-clear-days',
  'no-plane-fit',
];

function validateDetectedPlane(input: unknown): DetectedSolarPlane {
  const plane = asRecord(input, 'Each detected plane must be an object.');
  const azimuth = finiteNumber(plane.azimuth, 'Azimuth must be between 0 and 360 degrees.');
  if (azimuth < 0 || azimuth > 360) throw new SolarLayoutValidationError('Azimuth must be between 0 and 360 degrees.');
  const tilt = finiteNumber(plane.tilt, 'Tilt must be between 0 and 90 degrees.');
  if (tilt < 0 || tilt > 90) throw new SolarLayoutValidationError('Tilt must be between 0 and 90 degrees.');
  const dcKwp = finiteNumber(plane.dcKwp, 'Plane capacity must be a positive number.');
  if (dcKwp <= 0) throw new SolarLayoutValidationError('Plane capacity must be a positive number.');
  const effectiveKw = finiteNumber(plane.effectiveKw, 'Plane effective kW must be zero or more.');
  if (effectiveKw < 0) throw new SolarLayoutValidationError('Plane effective kW must be zero or more.');
  return {
    azimuth,
    tilt,
    dcKwp,
    effectiveKw,
    azimuthRange90: finiteRange(plane.azimuthRange90, 'Azimuth range must be two numbers.'),
    tiltRange90: finiteRange(plane.tiltRange90, 'Tilt range must be two numbers.'),
  };
}

const MAX_DETECTED_REASONS = 32;
const MAX_DETECTED_REASON_LENGTH = 200;
const DETECTED_CONFIDENCES: readonly string[] = ['high', 'medium', 'low'];
const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Validates a Wasm detect result from an untrusted upload. Plane bounds match
 * Swift `SolarLayoutPlane.isValid`. Plane count is 0-3, and 1-3 when detected.
 */
export function validateDetectedResult(input: unknown): DetectedSolarLayoutDTO {
  const result = asRecord(input, 'Detection result must be an object.');
  const status = DETECTED_STATUSES.find(candidate => candidate === result.status);
  if (!status) throw new SolarLayoutValidationError('Invalid detection status.');

  if (!Array.isArray(result.planes) || result.planes.length > 3) {
    throw new SolarLayoutValidationError('Include between 0 and 3 planes.');
  }
  if (status === 'detected' && result.planes.length === 0) {
    throw new SolarLayoutValidationError('A detected result needs 1 to 3 planes.');
  }
  const planes = result.planes.map(validateDetectedPlane);

  if (!Array.isArray(result.reasons) || !result.reasons.every(reason => typeof reason === 'string')) {
    throw new SolarLayoutValidationError('Reasons must be an array of strings.');
  }
  if (result.reasons.length > MAX_DETECTED_REASONS || result.reasons.some(reason => reason.length > MAX_DETECTED_REASON_LENGTH)) {
    throw new SolarLayoutValidationError(
      `Include at most ${MAX_DETECTED_REASONS} reasons of ${MAX_DETECTED_REASON_LENGTH} characters.`,
    );
  }

  const confidence = optionalNullableString(result.confidence, 'Confidence must be a string.');
  if (confidence !== undefined && confidence !== null && !DETECTED_CONFIDENCES.includes(confidence)) {
    throw new SolarLayoutValidationError('Confidence must be high, medium or low.');
  }
  const firstDay = optionalNullableString(result.firstDay, 'First day must be a string.');
  const lastDay = optionalNullableString(result.lastDay, 'Last day must be a string.');
  for (const day of [firstDay, lastDay]) {
    if (day !== undefined && day !== null && !DAY_PATTERN.test(day)) {
      throw new SolarLayoutValidationError('Days must use the YYYY-MM-DD format.');
    }
  }

  const shortfall = result.shortfall;
  if (shortfall !== undefined && shortfall !== null && !DETECTED_SHORTFALLS.includes(shortfall as DetectedSolarLayoutShortfall)) {
    throw new SolarLayoutValidationError('Invalid shortfall.');
  }

  const acClipKw = result.acClipKw;
  if (acClipKw !== undefined && acClipKw !== null && (typeof acClipKw !== 'number' || !Number.isFinite(acClipKw) || acClipKw <= 0)) {
    throw new SolarLayoutValidationError('AC clip kW must be a positive number.');
  }

  return {
    status,
    confidence,
    acClipKw: acClipKw as number | null | undefined,
    reasons: result.reasons,
    planes,
    historyDays: nonNegativeInteger(result.historyDays, 'History days must be a non-negative whole number.'),
    clearDays: nonNegativeInteger(result.clearDays, 'Clear days must be a non-negative whole number.'),
    firstDay,
    lastDay,
    shortfall: shortfall as DetectedSolarLayoutShortfall | null | undefined,
  };
}

export interface SolarSetupUpload {
  location?: { latitude: number; longitude: number; source: Exclude<LocationSource, 'estimated'> };
  manualLayout?: ManualSolarLayout;
  result?: {
    result: DetectedSolarLayoutDTO;
    detectedAt: Date;
    detectorVersion: number;
    resultLatitude: number;
    resultLongitude: number;
    resultLocationSource: LocationSource;
  };
}

export interface SolarSetupRejected {
  location?: string;
  manualLayout?: string;
  result?: string;
}

function validateUploadedResult(input: unknown): NonNullable<SolarSetupUpload['result']> {
  const result = asRecord(input, 'Detection upload must be an object.');
  if (typeof result.detectedAt !== 'string' || !ISO_8601_DATE_TIME_PATTERN.test(result.detectedAt)) {
    throw new SolarLayoutValidationError('detectedAt must be an ISO 8601 date-time.');
  }
  const detectedAt = new Date(result.detectedAt);
  if (Number.isNaN(detectedAt.getTime())) throw new SolarLayoutValidationError('detectedAt must be a valid date.');
  if (typeof result.detectorVersion !== 'number' || !Number.isInteger(result.detectorVersion)) {
    throw new SolarLayoutValidationError('Detector version must be a whole number.');
  }
  const coords = validateCoordinates(result.resultLatitude, result.resultLongitude);
  return {
    result: validateDetectedResult(result.result),
    detectedAt,
    detectorVersion: result.detectorVersion,
    resultLatitude: coords.latitude,
    resultLongitude: coords.longitude,
    resultLocationSource: validateLocationSource(result.resultLocationSource),
  };
}

function validateUploadedLocation(input: unknown): NonNullable<SolarSetupUpload['location']> {
  const location = asRecord(input, 'Location must be an object.');
  const coords = validateCoordinates(location.latitude, location.longitude);
  const source = validateLocationSource(location.source);
  if (source === 'estimated') throw new SolarLayoutValidationError('An uploaded location cannot be estimated.');
  return { ...coords, source };
}

/**
 * Validates the one-time solar setup upload from iOS. Each group (location,
 * manual layout, result) is validated on its own: an invalid group is dropped
 * and reported in `rejected`, the valid groups still apply. Only a body that is
 * not an object throws. Unknown top-level keys are ignored so newer clients can
 * send extra fields.
 */
export function validateSolarSetupUpload(input: unknown): { upload: SolarSetupUpload; rejected: SolarSetupRejected } {
  const body = asRecord(input, 'Solar setup upload must be an object.');
  const upload: SolarSetupUpload = {};
  const rejected: SolarSetupRejected = {};

  const groups: Array<{ key: keyof SolarSetupRejected; validate: (value: unknown) => void }> = [
    { key: 'location', validate: value => { upload.location = validateUploadedLocation(value); } },
    { key: 'manualLayout', validate: value => { upload.manualLayout = validateManualSolarLayout(value); } },
    { key: 'result', validate: value => { upload.result = validateUploadedResult(value); } },
  ];
  for (const { key, validate } of groups) {
    const value = body[key];
    if (value === undefined || value === null) continue;
    try {
      validate(value);
    } catch (error) {
      if (!(error instanceof SolarLayoutValidationError)) throw error;
      rejected[key] = error.message;
    }
  }

  return { upload, rejected };
}

export function validateManualSolarLayout(input: unknown): ManualSolarLayout {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new SolarLayoutValidationError('Manual solar layout must be an object.');
  }
  const limits = manualLimits();
  const systemsRaw = (input as Record<string, unknown>).systems;
  if (!Array.isArray(systemsRaw) || !limits.systems(systemsRaw.length)) {
    throw new SolarLayoutValidationError('Include between 1 and 10 solar systems.');
  }

  const systems: ManualSolarSystem[] = systemsRaw.map(sysRaw => {
    if (!sysRaw || typeof sysRaw !== 'object' || Array.isArray(sysRaw)) {
      throw new SolarLayoutValidationError('Each solar system must be an object.');
    }
    const sys = sysRaw as Record<string, unknown>;
    const id = cleanId(sys.id);
    const label = cleanLabel(sys.label);

    let installMonth: number | undefined;
    if (sys.installMonth !== undefined && sys.installMonth !== null) {
      if (typeof sys.installMonth !== 'number' || !limits.month(sys.installMonth)) {
        throw new SolarLayoutValidationError('Install month must be between 1 and 12.');
      }
      installMonth = sys.installMonth;
    }

    let installYear: number | undefined;
    if (sys.installYear !== undefined && sys.installYear !== null) {
      if (typeof sys.installYear !== 'number' || !limits.year(sys.installYear)) {
        throw new SolarLayoutValidationError('Install year must be between 1990 and 2100.');
      }
      installYear = sys.installYear;
    }

    let inverterAcKw: number | undefined;
    if (sys.inverterAcKw !== undefined && sys.inverterAcKw !== null) {
      if (typeof sys.inverterAcKw !== 'number' || !limits.inverter(sys.inverterAcKw)) {
        throw new SolarLayoutValidationError('Inverter AC kW must be a positive number.');
      }
      inverterAcKw = sys.inverterAcKw;
    }

    if (!Array.isArray(sys.faces) || !limits.faces(sys.faces.length)) {
      throw new SolarLayoutValidationError('Each system must have between 1 and 20 roof faces.');
    }

    const faces: ManualSolarFace[] = sys.faces.map(faceRaw => {
      if (!faceRaw || typeof faceRaw !== 'object' || Array.isArray(faceRaw)) {
        throw new SolarLayoutValidationError('Each roof face must be an object.');
      }
      const face = faceRaw as Record<string, unknown>;
      const faceId = cleanId(face.id);
      const faceLabel = cleanLabel(face.label);

      if (typeof face.panelCount !== 'number' || !limits.panels(face.panelCount)) {
        throw new SolarLayoutValidationError('Panel count must be a positive whole number.');
      }
      if (typeof face.panelWatts !== 'number' || !limits.watts(face.panelWatts)) {
        throw new SolarLayoutValidationError('Panel watts must be a positive number.');
      }

      let azimuthDegrees: number | undefined;
      if (face.azimuthDegrees !== undefined && face.azimuthDegrees !== null) {
        if (typeof face.azimuthDegrees !== 'number' || !limits.azimuth(face.azimuthDegrees)) {
          throw new SolarLayoutValidationError('Azimuth must be between 0 and 360 degrees.');
        }
        azimuthDegrees = face.azimuthDegrees;
      }

      let tiltDegrees: number | undefined;
      if (face.tiltDegrees !== undefined && face.tiltDegrees !== null) {
        if (typeof face.tiltDegrees !== 'number' || !limits.tilt(face.tiltDegrees)) {
          throw new SolarLayoutValidationError('Tilt must be between 0 and 90 degrees.');
        }
        tiltDegrees = face.tiltDegrees;
      }

      return {
        ...(faceId ? { id: faceId } : {}),
        ...(faceLabel ? { label: faceLabel } : {}),
        panelCount: face.panelCount,
        panelWatts: face.panelWatts,
        ...(azimuthDegrees !== undefined ? { azimuthDegrees } : {}),
        ...(tiltDegrees !== undefined ? { tiltDegrees } : {}),
      };
    });

    return {
      ...(id ? { id } : {}),
      ...(label ? { label } : {}),
      ...(installMonth !== undefined ? { installMonth } : {}),
      ...(installYear !== undefined ? { installYear } : {}),
      ...(inverterAcKw !== undefined ? { inverterAcKw } : {}),
      faces,
    };
  });

  return { systems };
}
