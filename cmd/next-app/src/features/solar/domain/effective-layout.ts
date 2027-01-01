import { layoutRules } from './layout-rules';
import type { ManualSolarLayout, SiteSolarLayoutRow, DetectedSolarLayoutDTO, DetectedSolarPlane } from '../contracts/layout';

export interface EffectiveSolarPlane {
  label?: string;
  dcKwp: number;
  azimuth: number;
  tilt: number;
  isManual: boolean;
}

export interface EffectiveSolarLayout {
  isManual: boolean;
  totalDcKwp: number;
  confidence: 'high' | 'medium' | 'low' | 'manual';
  planes: EffectiveSolarPlane[];
}

// Matches ForecastLayoutRules.Source. The adapters translate wire values, Core chooses the layout.
const sources = ['unavailable', 'detected', 'manual'] as const;
function forecastSource(manual: ManualSolarLayout | null, result: DetectedSolarLayoutDTO | null) {
  if (!manual && !result) return 'unavailable';
  return sources[layoutRules().source(
    Number(Boolean(manual?.systems.length)),
    Number(result?.status === 'detected' && result.planes.length > 0),
    Number(result?.confidence === 'high'),
    Number(result?.confidence === 'medium'),
  )];
}

export function isUsableDetectedResult(result: DetectedSolarLayoutDTO | null): result is DetectedSolarLayoutDTO {
  return forecastSource(null, result) === 'detected';
}

export function largestDetectedPlane(result: DetectedSolarLayoutDTO | null): DetectedSolarPlane | null {
  if (!result || result.planes.length === 0) return null;
  const rules = layoutRules();
  return result.planes.reduce((best, plane) => rules.prefers(plane.dcKwp, best.dcKwp) ? plane : best);
}

export function resolveEffectiveSolarLayout(
  solarLayout: SiteSolarLayoutRow | null,
): EffectiveSolarLayout | null {
  const detected = solarLayout?.result ?? null;
  const manual = solarLayout?.manualLayout ?? null;
  const source = forecastSource(manual, detected);
  if (source === 'manual' && manual) {
    return buildManualEffectiveLayout(manual, largestDetectedPlane(detected));
  }

  if (source === 'detected' && detected) {
    const planes: EffectiveSolarPlane[] = detected.planes.map(plane => ({
      dcKwp: plane.dcKwp,
      azimuth: plane.azimuth,
      tilt: plane.tilt,
      isManual: false,
    }));
    const totalDcKwp = planes.reduce((sum, p) => sum + p.dcKwp, 0);
    return {
      isManual: false,
      totalDcKwp,
      confidence: detected.confidence === 'high' ? 'high' : 'medium',
      planes,
    };
  }

  return null;
}

function buildManualEffectiveLayout(
  manual: ManualSolarLayout,
  fallbackPlane: DetectedSolarPlane | null,
): EffectiveSolarLayout {
  const rules = layoutRules();
  const defaultAzimuth = fallbackPlane?.azimuth ?? rules.defaultAzimuth();
  const defaultTilt = fallbackPlane?.tilt ?? rules.defaultTilt();
  const planes: EffectiveSolarPlane[] = [];

  for (const system of manual.systems) {
    for (const face of system.faces) {
      const dcKwp = rules.capacity(face.panelCount, face.panelWatts);
      planes.push({
        label: face.label ?? system.label,
        dcKwp,
        azimuth: face.azimuthDegrees ?? defaultAzimuth,
        tilt: face.tiltDegrees ?? defaultTilt,
        isManual: true,
      });
    }
  }

  return {
    isManual: true,
    totalDcKwp: planes.reduce((sum, p) => sum + p.dcKwp, 0),
    confidence: 'manual',
    planes,
  };
}

/** NaN carries a missing rating across the numeric bridge. Never cap using only some inverters. */
export function resolveAcClipKw(row: SiteSolarLayoutRow, isManual: boolean): number | null {
  const rules = layoutRules();
  const ratings = isManual
    ? row.manualLayout?.systems.map(system => system.inverterAcKw)
    : [row.result?.acClipKw];
  if (!ratings?.length) return null;
  let total = 0;
  for (const rating of ratings) {
    total = rules.addingInverter(total, typeof rating === 'number' ? rating : NaN);
  }
  return Number.isNaN(total) ? null : total;
}
