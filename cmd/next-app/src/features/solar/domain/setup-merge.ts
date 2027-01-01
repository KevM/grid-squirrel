import type { SiteSolarLayoutRow } from '../contracts/layout';
import { isUsableDetectedResult } from './effective-layout';
import { CURRENT_SOLAR_DETECTOR_VERSION } from './detected-layout';
import { roundCoord } from './layout-validation';
import type { SolarSetupUpload } from './setup-upload';

/** Choose each part independently against the locked server row. */
export function mergeSetup(current: SiteSolarLayoutRow, upload: SolarSetupUpload) {
  const applyLocation = current.latitude === null && upload.location !== undefined;
  const applyManual =
    current.manualLayout === null && current.manualSetAt === null && upload.manualLayout !== undefined;

  const location = applyLocation ? upload.location : undefined;
  const lat = location ? roundCoord(location.latitude) : current.latitude;
  const lon = location ? roundCoord(location.longitude) : current.longitude;

  const incoming = upload.result;
  // A usable upload fills in for any non-usable server result; a non-usable
  // upload (a stale failure) only applies when the server has no result at all.
  const resultToApply =
    incoming !== undefined &&
    (isUsableDetectedResult(incoming.result)
      ? !isUsableDetectedResult(current.status === 'detected' ? current.result : null)
      : current.result === null) &&
    lat !== null &&
    lon !== null &&
    roundCoord(lat) === roundCoord(incoming.resultLatitude) &&
    roundCoord(lon) === roundCoord(incoming.resultLongitude) &&
    incoming.detectorVersion === CURRENT_SOLAR_DETECTOR_VERSION
      ? incoming
      : undefined;
  const applyResult = resultToApply !== undefined;
  const manualToApply = applyManual ? upload.manualLayout : undefined;

  return {
    location, lat, lon, resultToApply, manualToApply,
    applied: { location: applyLocation, manualLayout: applyManual, result: applyResult },
  };
}
