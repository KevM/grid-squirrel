import type {
  DetectedSolarLayoutDTO, DetectedSolarLayoutShortfall, DetectedSolarLayoutStatus, DetectedSolarPlane,
} from '../contracts/layout';
import { asRecord, SolarLayoutValidationError } from './layout-validation';

export const CURRENT_SOLAR_DETECTOR_VERSION = 2;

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
