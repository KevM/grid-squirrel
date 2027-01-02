import { activeFeeds, withLockedCalendars } from './calendar-transaction';
import type { TripSkipReason } from '../contracts/calendar';
import {
    baselineDriftDue, computeFinishedDriveDeductions, mergeFinishedTripsForDeduction,
    type FinishedTripForDeduction, type VehiclePruneCar,
} from '../domain/finished-drives';
import type { Pool, PoolClient } from 'pg';
import { insertVehicleSocSnapshot, readVehicleSnapshots } from './vehicle-snapshots';
import { numberOrNull, storedTripEnergy } from './forecast-trips';

// One statement gives the idle decision a consistent snapshot. Never use these
// rows to write deductions. Re-read under calendar locks whenever work is due.
export async function needsPruning(db: Pool, siteId: string, now: Date, cars: readonly VehiclePruneCar[]) {
    const baselineCars = cars.filter(car => car.driving.dailyBaselineMiles > 0);
    const { rows } = await db.query<{
        pending: boolean;
        earliest: Date | null;
        job_id: string | null;
        recorded_at: Date | null;
    }>(`SELECT EXISTS (SELECT 1 FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND end_at <= $2)
            OR EXISTS (SELECT 1 FROM "SiteProcessedCalendarTrip" WHERE site_id = $1) AS pending,
            feeds.earliest, car.job_id, latest.recorded_at
        FROM (SELECT min(created_at) AS earliest FROM "SiteCalendarSubscription" WHERE site_id = $1) feeds
        LEFT JOIN unnest($3::text[]) AS car(job_id) ON true
        LEFT JOIN LATERAL (
            SELECT recorded_at FROM "VehicleSocSnapshot"
            WHERE site_id = $1 AND vehicle_job_id = car.job_id
            ORDER BY recorded_at DESC, id DESC LIMIT 1
        ) latest ON true`, [siteId, now, baselineCars.map(car => car.jobId)]);
    if (rows[0].pending) return true;
    const latest = new Map(rows.map(row => [row.job_id, row.recorded_at]));
    return baselineCars.some(car => baselineDriftDue(car, latest.get(car.jobId) ?? null, rows[0].earliest, now));
}

/**
 * Folds any finished trips (`end_at <= now`) and prorated daily baseline drift into
 * `VehicleSocSnapshot`, then deletes finished rows in one transaction (used on 304 Not Modified).
 */
export async function pruneFinishedTrips(
    db: Pool,
    siteId: string,
    now: Date,
    cars: readonly VehiclePruneCar[] | ((client: PoolClient) => Promise<readonly VehiclePruneCar[]>),
): Promise<number> {
    return withLockedCalendars(db, siteId, 'all', async (client, _feeds, earliestCreated) => {
        // The scheduled reader resolves jobs under the same locks as replacement.
        const pruneCars = typeof cars === 'function' ? await cars(client) : cars;
        const deleted = await pruneAndDeductInTx(client, siteId, now, pruneCars, earliestCreated, []);
        if (deleted > 0) {
            // Reject a sync whose cutoff predates this deletion, even for trips
            // without exclusions or chain overrides. Keep fetch validators intact.
            await client.query(
                'UPDATE "SiteCalendarSubscription" SET updated_at = clock_timestamp() WHERE site_id = $1',
                [siteId],
            );
        }
        return { value: deleted };
    });
}

export async function pruneAndDeductInTx(
    client: PoolClient,
    siteId: string,
    now: Date,
    cars: readonly VehiclePruneCar[],
    earliestSubscriptionCreatedAt: Date | null,
    plannedFinished: readonly FinishedTripForDeduction[],
): Promise<number> {
    const finishedRes = await client.query<{
        event_uid_hash: string;
        vehicle_job_id: string;
        start_at: Date;
        end_at: Date;
        distance_miles: number | string | null;
        estimated_wall_kwh: number | string | null;
        return_wall_kwh: number | string | null;
        excluded: boolean;
        skip_reason: TripSkipReason | null;
    }>(
        `SELECT event_uid_hash, vehicle_job_id,
                start_at,
                end_at,
                -- Keep the event key so a newly routed leg can replace it during this sync.
                CASE WHEN NOT home_changed THEN distance_miles END AS distance_miles,
                CASE WHEN NOT home_changed THEN estimated_wall_kwh END AS estimated_wall_kwh,
                CASE WHEN NOT home_changed THEN return_wall_kwh END AS return_wall_kwh,
                excluded, skip_reason
         FROM "SiteCalendarTripForecast"
         WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()}) AND (estimated_wall_kwh IS NOT NULL OR distance_miles IS NOT NULL)`,
        [siteId, now],
    );

    // The feed identifies whose access to check after the stop itself is gone.
    // The existing retention schedule wakes at the earliest outstanding return.
    await client.query(
        `WITH saved AS (
            INSERT INTO "SiteCalendarReturn" AS r (site_id, vehicle_job_id, subscription_id, available_at)
            SELECT site_id, vehicle_job_id, subscription_id, max(return_at)
            FROM "SiteCalendarTripForecast"
            WHERE site_id = $1 AND end_at <= $2 AND subscription_id IN (${activeFeeds()}) AND return_at > $2 AND NOT home_changed AND distance_miles IS NOT NULL AND NOT excluded AND skip_reason IS NULL
            GROUP BY site_id, vehicle_job_id, subscription_id
            ON CONFLICT (site_id, vehicle_job_id, subscription_id) DO UPDATE
            SET available_at = GREATEST(r.available_at, excluded.available_at)
            RETURNING vehicle_job_id, available_at
        )
        UPDATE "SiteLoadProfile" p
        SET vehicle_unavailable_until = LEAST(p.vehicle_unavailable_until, saved.next_expiry)
        FROM (SELECT vehicle_job_id, min(available_at) AS next_expiry FROM saved GROUP BY vehicle_job_id) saved
        WHERE p.site_id = $1 AND p.id = saved.vehicle_job_id`,
        [siteId, now],
    );

    const deletedRes = await client.query(
        'DELETE FROM "SiteCalendarTripForecast" WHERE site_id = $1 AND end_at <= $2',
        [siteId, now],
    );

    // Clear identifiers left by older versions, including on unsubscribe.
    await client.query('DELETE FROM "SiteProcessedCalendarTrip" WHERE site_id = $1', [siteId]);

    if (cars.length > 0) {
        const latestSnapshots = await readVehicleSnapshots(client, siteId, 'latest');
        const latestConfirmedAnchors = await readVehicleSnapshots(client, siteId, 'direct');

        const drivingByJob = new Map(cars.map(car => [car.jobId, car.driving]));
        const cachedFinished: FinishedTripForDeduction[] = finishedRes.rows.map(row => ({
            eventUidHash: row.event_uid_hash,
            vehicleJobId: row.vehicle_job_id,
            startAt: row.start_at,
            endAt: row.end_at,
            estimatedWallKwh: storedTripEnergy(row, drivingByJob.get(row.vehicle_job_id)),
            returnWallKwh: numberOrNull(row.return_wall_kwh),
            excluded: row.excluded,
            skipReason: row.skip_reason,
        }));
        const finishedTrips = mergeFinishedTripsForDeduction(cachedFinished, plannedFinished);

        const deductions = computeFinishedDriveDeductions({
            cars,
            latestSnapshots,
            latestConfirmedAnchors,
            finishedTrips,
            earliestSubscriptionCreatedAt,
            now,
        });
        for (const deduction of deductions) {
            await insertVehicleSocSnapshot(client, siteId, deduction.vehicleJobId, {
                socPct: deduction.socPct,
                unclampedSocPct: deduction.unclampedSocPct,
                source: 'estimated_drift',
                confidence: 'estimated',
                recordedAt: deduction.recordedAt,
            });
        }
    }

    return deletedRes.rowCount ?? 0;
}
