import type { TripForecast, TripSkipReason } from '../contracts/calendar';
import type { PoolClient } from 'pg';
import type { PlannedTrip } from './trip-chainer';
import { drivingWallKwh, resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';

export interface RawTripRow {
    home_changed: boolean;
    driving_settings?: Parameters<typeof resolveCarDrivingSettings>[0] | null;
    id: string | number;
    subscription_id: string;
    vehicle_job_id: string;
    event_uid_hash: string;
    trip_date: string;
    start_at: Date;
    end_at: Date;
    depart_at: Date | null;
    return_at: Date | null;
    display_title: string;
    distance_miles: number | string | null;
    estimated_wall_kwh: number | string | null;
    return_wall_kwh?: number | string | null;
    chained_from_previous: boolean;
    chain_override?: boolean | null;
    excluded: boolean;
    skip_reason: TripSkipReason | null;
}

export const numberOrNull = (value: number | string | null) => (value === null ? null : Number(value));

export const TRIP_COLUMNS = `id, home_changed, subscription_id, vehicle_job_id, event_uid_hash, to_char(trip_date, 'YYYY-MM-DD') AS trip_date,
    start_at, end_at, depart_at, return_at, display_title, distance_miles, estimated_wall_kwh, return_wall_kwh, chained_from_previous, chain_override, excluded, skip_reason,
    CASE WHEN estimated_wall_kwh IS NULL THEN (
        SELECT j.car_settings FROM "SiteLoadProfile" j
        WHERE j.site_id = "SiteCalendarTripForecast".site_id AND j.id = vehicle_job_id AND j.kind = 'car'
    ) END AS driving_settings`;

/** Preserve recorded estimates. Older rows can have only routed mileage. */
export function storedTripEnergy(
    row: Pick<RawTripRow, 'estimated_wall_kwh' | 'distance_miles'>,
    driving: Parameters<typeof drivingWallKwh>[1] | undefined,
): number | null {
    if (row.estimated_wall_kwh !== null) return Number(row.estimated_wall_kwh);
    if (row.distance_miles == null || !driving) return null;
    return Math.round(drivingWallKwh(Number(row.distance_miles), driving) * 100) / 100;
}

export function mapTrip(row: RawTripRow): TripForecast {
    // Older routed trips may predate energy estimates. Never expose car settings on a trip.
    const miles = numberOrNull(row.distance_miles);
    const energy = storedTripEnergy(row, !row.excluded && !row.skip_reason && row.driving_settings
        ? resolveCarDrivingSettings(row.driving_settings)
        : undefined);
    return {
        id: Number(row.id),
        subscriptionId: row.subscription_id,
        vehicleJobId: row.vehicle_job_id,
        eventUidHash: row.event_uid_hash,
        date: row.trip_date,
        startAt: row.start_at.toISOString(),
        endAt: row.end_at.toISOString(),
        departAt: row.depart_at?.toISOString() ?? null,
        returnAt: row.return_at?.toISOString() ?? null,
        displayTitle: row.display_title,
        distanceMiles: miles,
        estimatedWallKwh: energy,
        returnWallKwh: row.return_wall_kwh === undefined ? null : numberOrNull(row.return_wall_kwh),
        chainedFromPrevious: row.chained_from_previous,
        chainOverride: row.chain_override ?? null,
        excluded: row.excluded,
        skipReason: row.skip_reason,
        ...(row.home_changed ? { homeChanged: true } : {}),
    };
}

/** Inserts planned trips; trips for a non-car or deleted job are dropped rather than failing the batch. */
export async function insertTrips(client: PoolClient, siteId: string, subscriptionId: string, trips: readonly PlannedTrip[]): Promise<void> {
    if (trips.length === 0) return;
    const json = trips.map(trip => ({
        vehicle_job_id: trip.vehicleJobId,
        event_uid_hash: trip.eventUidHash,
        trip_date: trip.localDate,
        start_at: trip.start.toInstant().toString(),
        end_at: trip.end.toInstant().toString(),
        depart_at: trip.departAt.toInstant().toString(),
        return_at: trip.returnAt.toInstant().toString(),
        display_title: trip.displayTitle,
        location_hash: trip.locationHash,
        distance_miles: trip.distanceMiles,
        estimated_wall_kwh: trip.estimatedWallKwh,
        return_wall_kwh: trip.returnWallKwh,
        chained_from_previous: trip.chainedFromPrevious,
        chain_override: trip.chainOverride ?? null,
        excluded: trip.excluded,
        skip_reason: trip.skipReason,
    }));
    await client.query(
        `INSERT INTO "SiteCalendarTripForecast" (
           site_id, subscription_id, vehicle_job_id, event_uid_hash, trip_date, start_at, end_at,
           depart_at, return_at, display_title, location_hash, distance_miles, estimated_wall_kwh,
           return_wall_kwh, chained_from_previous, chain_override, excluded, skip_reason)
         SELECT $1, $2, t.vehicle_job_id, t.event_uid_hash, t.trip_date, t.start_at, t.end_at,
           t.depart_at, t.return_at, t.display_title, t.location_hash, t.distance_miles,
           t.estimated_wall_kwh, t.return_wall_kwh, t.chained_from_previous, t.chain_override, t.excluded, t.skip_reason
         FROM jsonb_to_recordset($3::jsonb) AS t(
           vehicle_job_id text, event_uid_hash text, trip_date date, start_at timestamptz,
           end_at timestamptz, depart_at timestamptz, return_at timestamptz, display_title text,
           location_hash text, distance_miles double precision, estimated_wall_kwh double precision,
           return_wall_kwh double precision, chained_from_previous boolean, chain_override boolean, excluded boolean,
           skip_reason text)
         WHERE EXISTS (
           SELECT 1 FROM "SiteLoadProfile" p
           WHERE p.site_id = $1 AND p.id = t.vehicle_job_id AND p.kind = 'car')
         ON CONFLICT (site_id, event_uid_hash, vehicle_job_id) DO NOTHING`,
        [siteId, subscriptionId, JSON.stringify(json)],
    );
}
