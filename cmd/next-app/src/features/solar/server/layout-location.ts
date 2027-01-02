import type { Pool, PoolClient } from 'pg';
import type { LocationSource } from '../contracts/layout';
import { validateCoordinates, validateLocationSource } from '../domain/layout-validation';
import { lockLayout, writeLayout } from './layout-transaction';
import { mapRow, type RawSolarLayoutRow } from './layout-row';

type Location = { latitude: number; longitude: number; source: LocationSource };

// Moving and clearing both discard detector evidence tied to old coordinates.
// Manual panels and other site preferences survive.
async function replaceLocation(client: PoolClient, siteId: string, location: Location | null, now: Date) {
  const { rows } = await client.query<RawSolarLayoutRow>(
    `UPDATE "SiteSolarLayout"
     SET latitude = $2, longitude = $3, location_source = $4, location_set_at = $5,
         result = NULL, status = 'pending', detected_at = NULL, attempted_at = NULL,
         detector_version = NULL, result_latitude = NULL, result_longitude = NULL,
         result_location_source = NULL, reveal_owed = false, updated_at = $6
     WHERE site_id = $1 RETURNING *`,
    [siteId, location?.latitude ?? null, location?.longitude ?? null, location?.source ?? null, location ? now : null, now],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export function setLocation(db: Pool, siteId: string, location: Location, now: Date) {
  const { latitude, longitude } = validateCoordinates(location.latitude, location.longitude);
  const source = validateLocationSource(location.source);
  return writeLayout(db, siteId, async client => {
    const current = await lockLayout(client, siteId);
    if (current.latitude !== latitude || current.longitude !== longitude) {
      const value = await replaceLocation(client, siteId, { latitude, longitude, source }, now);
      if (!value) throw new Error('Locked solar layout disappeared');
      return { value, invalidate: true, locationChanged: true };
    }
    const { rows } = await client.query<RawSolarLayoutRow>(
      `UPDATE "SiteSolarLayout" SET location_source = $2, location_set_at = $3, updated_at = $3
       WHERE site_id = $1 RETURNING *`, [siteId, source, now],
    );
    return { value: mapRow(rows[0]), invalidate: false };
  });
}

export function clearLocation(db: Pool, siteId: string, now: Date) {
  return writeLayout(db, siteId, async client => {
    const value = await replaceLocation(client, siteId, null, now);
    return { value, invalidate: value !== null, locationChanged: true };
  });
}
