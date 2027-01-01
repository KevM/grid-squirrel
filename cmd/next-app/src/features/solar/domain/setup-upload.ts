import type { DetectedSolarLayoutDTO, LocationSource, ManualSolarLayout } from '../contracts/layout';
import { validateDetectedResult } from './detected-layout';
import { validateManualSolarLayout } from './manual-layout';
import { asRecord, SolarLayoutValidationError, validateCoordinates, validateLocationSource } from './layout-validation';

const ISO_8601_DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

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
