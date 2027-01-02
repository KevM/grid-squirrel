import type { Pool } from 'pg';
import { withLockedCalendars } from './calendar-transaction';
import { drivingWallKwh, resolveCarDrivingSettings } from '@/features/load-planning/domain/driving-settings';

// Shared car edits affect all owners. Invalidate every feed once under the same
// locks as replacement, without loading private URLs or opening calendars.
export async function invalidateCarForecasts(db: Pool, siteId: string, now: Date) {
    await withLockedCalendars(db, siteId, 'all', async client => {
        // Bump the basis to reject plans already in flight, and force a full owner refresh.
        await client.query(`UPDATE "SiteCalendarSubscription"
            SET last_parsed_at = NULL, last_status = 'pending', updated_at = clock_timestamp() WHERE site_id = $1`, [siteId]);
        // Excluded routes must be replanned on restore. Active routes remain usable
        // until each owner refreshes, including for deduction and return timing.
        await client.query(`UPDATE "SiteCalendarTripForecast"
            SET distance_miles = NULL, estimated_wall_kwh = NULL, return_wall_kwh = NULL, skip_reason = NULL
            WHERE site_id = $1 AND end_at > $2 AND excluded`, [siteId, now]);
        const cars = await client.query<{ id: string; car_settings: Parameters<typeof resolveCarDrivingSettings>[0] }>(
            `SELECT id, car_settings FROM "SiteLoadProfile" WHERE site_id = $1 AND kind = 'car' AND car_settings IS NOT NULL`,
            [siteId],
        );
        const rates = cars.rows.map(car => ({
            id: car.id,
            perMile: drivingWallKwh(1, resolveCarDrivingSettings(car.car_settings)),
        })).filter(rate => Number.isFinite(rate.perMile));

        // Keep the previous return leg's share of total consumption. PostgreSQL
        // evaluates both expressions against the unmodified row.
        if (rates.length) {
            await client.query(`
                UPDATE "SiteCalendarTripForecast" AS trip
                SET estimated_wall_kwh = round((distance_miles * car.per_mile)::numeric, 2),
                    return_wall_kwh = CASE WHEN estimated_wall_kwh > 0
                        THEN round((distance_miles * car.per_mile * return_wall_kwh / estimated_wall_kwh)::numeric, 2)
                        ELSE return_wall_kwh END
                FROM unnest($3::text[], $4::float8[]) AS car(job_id, per_mile)
                WHERE trip.site_id = $1 AND trip.end_at > $2 AND trip.vehicle_job_id = car.job_id
                  AND NOT excluded AND skip_reason IS NULL AND distance_miles IS NOT NULL`,
            [siteId, now, rates.map(rate => rate.id), rates.map(rate => rate.perMile)]);
        }
        return { value: undefined };
    });
}
