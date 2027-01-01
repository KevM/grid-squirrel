import type { LocationSource } from '../contracts/layout';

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

export function asRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new SolarLayoutValidationError(message);
  }
  return value as Record<string, unknown>;
}
