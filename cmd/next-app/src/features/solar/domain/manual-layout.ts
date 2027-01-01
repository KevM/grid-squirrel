import type { ManualSolarFace, ManualSolarLayout, ManualSolarSystem } from '../contracts/layout';
import { layoutRules } from './layout-rules';
import { asRecord, SolarLayoutValidationError } from './layout-validation';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function cleanLabel(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Label must be a string.');
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (!layoutRules().labelLength(trimmed.length)) throw new SolarLayoutValidationError('Label must be 80 characters or fewer.');
  return trimmed;
}

function cleanId(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') throw new SolarLayoutValidationError('Id must be a string.');
  const lowered = value.toLowerCase();
  if (!UUID_PATTERN.test(lowered)) throw new SolarLayoutValidationError('Id must be a UUID.');
  return lowered;
}

function numberField(value: unknown, valid: (n: number) => number, message: string): number {
  if (typeof value !== 'number' || !valid(value)) throw new SolarLayoutValidationError(message);
  return value;
}

function optionalNumber(value: unknown, valid: (n: number) => number, message: string) {
  return value == null ? undefined : numberField(value, valid, message);
}

function identity(record: Record<string, unknown>) {
  const id = cleanId(record.id);
  const label = cleanLabel(record.label);
  return { ...(id ? { id } : {}), ...(label ? { label } : {}) };
}

function parseFace(input: unknown): ManualSolarFace {
  const face = asRecord(input, 'Each roof face must be an object.');
  const limits = layoutRules();
  const fields = identity(face);
  const panelCount = numberField(face.panelCount, limits.panels, 'Panel count must be a positive whole number.');
  const panelWatts = numberField(face.panelWatts, limits.watts, 'Panel watts must be a positive number.');
  const azimuthDegrees = optionalNumber(face.azimuthDegrees, limits.azimuth, 'Azimuth must be between 0 and 360 degrees.');
  const tiltDegrees = optionalNumber(face.tiltDegrees, limits.tilt, 'Tilt must be between 0 and 90 degrees.');
  return {
    ...fields, panelCount, panelWatts,
    ...(azimuthDegrees !== undefined ? { azimuthDegrees } : {}),
    ...(tiltDegrees !== undefined ? { tiltDegrees } : {}),
  };
}

function parseSystem(input: unknown): ManualSolarSystem {
  const system = asRecord(input, 'Each solar system must be an object.');
  const limits = layoutRules();
  const fields = identity(system);
  const installMonth = optionalNumber(system.installMonth, limits.month, 'Install month must be between 1 and 12.');
  const installYear = optionalNumber(system.installYear, limits.year, 'Install year must be between 1990 and 2100.');
  const inverterAcKw = optionalNumber(system.inverterAcKw, limits.inverter, 'Inverter AC kW must be a positive number.');
  if (!Array.isArray(system.faces) || !limits.faces(system.faces.length)) {
    throw new SolarLayoutValidationError('Each system must have between 1 and 20 roof faces.');
  }
  return {
    ...fields,
    ...(installMonth !== undefined ? { installMonth } : {}),
    ...(installYear !== undefined ? { installYear } : {}),
    ...(inverterAcKw !== undefined ? { inverterAcKw } : {}),
    faces: system.faces.map(parseFace),
  };
}

export function validateManualSolarLayout(input: unknown): ManualSolarLayout {
  const { systems } = asRecord(input, 'Manual solar layout must be an object.');
  if (!Array.isArray(systems) || !layoutRules().systems(systems.length)) {
    throw new SolarLayoutValidationError('Include between 1 and 10 solar systems.');
  }
  return { systems: systems.map(parseSystem) };
}
