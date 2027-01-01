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

export function isUsableDetectedResult(result: DetectedSolarLayoutDTO | null): result is DetectedSolarLayoutDTO {
  if (!result || result.planes.length === 0) return false;
  return result.status === 'detected' && (result.confidence === 'high' || result.confidence === 'medium');
}

export function largestDetectedPlane(result: DetectedSolarLayoutDTO | null): DetectedSolarPlane | null {
  if (!result || result.planes.length === 0) return null;
  return result.planes.reduce((best, plane) => (plane.dcKwp > best.dcKwp ? plane : best), result.planes[0]);
}

export function resolveEffectiveSolarLayout(
  solarLayout: SiteSolarLayoutRow | null,
): EffectiveSolarLayout | null {
  const detected = solarLayout?.result ?? null;
  const fallbackPlane = largestDetectedPlane(detected);

  if (solarLayout?.manualLayout && solarLayout.manualLayout.systems.length > 0) {
    return buildManualEffectiveLayout(solarLayout.manualLayout, fallbackPlane);
  }

  if (isUsableDetectedResult(detected)) {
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
  const defaultAzimuth = fallbackPlane?.azimuth ?? 180;
  const defaultTilt = fallbackPlane?.tilt ?? 20;
  const planes: EffectiveSolarPlane[] = [];

  for (const system of manual.systems) {
    for (const face of system.faces) {
      const dcKwp = (face.panelCount * face.panelWatts) / 1000;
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
