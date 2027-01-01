import { createHash } from 'node:crypto';
import type { SolarHomeLocationDTO } from '../contracts/forecast';
import type { Site } from '@/lib/db-types';
import { roundCoord } from '../domain/layout-validation';
import type { SiteSolarLayoutRow, SolarLayoutDTO } from '../contracts/layout';
import { resolveAcClipKw, resolveEffectiveSolarLayout } from '../domain/effective-layout';

export const OPEN_METEO_MODEL_VERSION = 'open-meteo-haydavies-1';

export interface SolarForecastConfiguration {
  location: SolarHomeLocationDTO;
  layout: SolarLayoutDTO;
  fingerprint: string;
  cacheRevision: string;
}

export function computeForecastConfiguration(
  site: Pick<Site, 'id' | 'timezone'>,
  solarLayoutRecord: SiteSolarLayoutRow | null,
): SolarForecastConfiguration | null {
  if (!solarLayoutRecord || solarLayoutRecord.latitude === null || solarLayoutRecord.longitude === null) {
    return null;
  }

  const effective = resolveEffectiveSolarLayout(solarLayoutRecord);
  if (!effective || effective.planes.length === 0 || effective.confidence === 'low') {
    return null;
  }

  const latitude = roundCoord(solarLayoutRecord.latitude);
  const longitude = roundCoord(solarLayoutRecord.longitude);
  const acClipKw = resolveAcClipKw(solarLayoutRecord, effective.isManual);
  const detectedDate = effective.isManual ? solarLayoutRecord.manualSetAt : solarLayoutRecord.detectedAt;
  const detectedAtSec = detectedDate ? Math.floor(detectedDate.getTime() / 1000) : null;

  const layout: SolarLayoutDTO = {
    planes: effective.planes.map(plane => ({
      azimuth: plane.azimuth,
      tilt: plane.tilt,
      dcKwp: plane.dcKwp,
    })),
    acClipKw,
    confidence: effective.confidence === 'manual' ? 'high' : effective.confidence,
    detectedAt: detectedAtSec,
    isManual: effective.isManual,
  };

  const sortedPlanes = layout.planes
    .map(p => `${p.azimuth},${p.tilt},${p.dcKwp}`)
    .sort()
    .join(';');

  const fingerprintInput = [
    'open-meteo',
    OPEN_METEO_MODEL_VERSION,
    latitude.toFixed(2),
    longitude.toFixed(2),
    sortedPlanes,
    acClipKw !== null ? String(acClipKw) : 'none',
    site.timezone,
  ].join('|');

  const fingerprint = createHash('sha256').update(fingerprintInput).digest('hex').slice(0, 32);
  const cacheRevision = `${fingerprint}@${detectedAtSec !== null ? String(detectedAtSec) : 'none'}`;

  return {
    location: { latitude, longitude },
    layout,
    fingerprint,
    cacheRevision,
  };
}
