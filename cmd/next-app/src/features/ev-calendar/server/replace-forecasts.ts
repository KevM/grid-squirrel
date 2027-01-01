import { withLockedCalendars } from './calendar-transaction';
import type { TripForecast } from '../contracts/calendar';
import { type FinishedTripForDeduction, type VehiclePruneCar } from '../domain/finished-drives';
import type { Pool } from 'pg';
import { tripKey } from '../domain/trip-key';
import type { PlannedTrip } from './trip-chainer';
import { type SiteForecastBasis, readForecastBasis, matchesForecastBasis } from './forecast-basis';
import { type RawTripRow, TRIP_COLUMNS, mapTrip, insertTrips } from './forecast-trips';
import { pruneAndDeductInTx } from './prune-trips';

export interface CalendarFetchRecord {
    matchedTags?: string[];
    status: string;
    fetchedAt: Date;
    /** Set when the body was parsed; leave undefined on 304 or failure. */
    parsedAt?: Date;
    /** Undefined keeps the stored validators. */
    etag?: string | null;
    lastModified?: string | null;
}

/** Records one fetch. `parsedAt` and validators are only written when given (304s keep them). */
export async function writeFetchRecord(db: Pick<Pool, 'query'>, subscriptionId: string, record: CalendarFetchRecord): Promise<void> {
    await db.query(
        `UPDATE "SiteCalendarSubscription"
         SET last_status = $2,
             matched_tags = COALESCE($9, matched_tags),
             last_fetched_at = $3,
             last_parsed_at = COALESCE($4, last_parsed_at),
             etag = CASE WHEN $5 THEN $6 ELSE etag END,
             last_modified = CASE WHEN $7 THEN $8 ELSE last_modified END
         WHERE id = $1`,
        [
            subscriptionId, record.status, record.fetchedAt, record.parsedAt ?? null,
            record.etag !== undefined, record.etag ?? null,
            record.lastModified !== undefined, record.lastModified ?? null, record.matchedTags ?? null,
        ],
    );
}

export interface SubscriptionForecast {
    subscriptionId: string;
    trips: readonly PlannedTrip[] | null;
    fetch?: CalendarFetchRecord;
}

/**
 * Replaces the forecasts of the given calendars in one transaction, if `basis` is still current;
 * otherwise stores nothing and returns null, so the caller re-plans. When `pruning` is given,
 * finished trips (`end_at <= now`) are folded into `VehicleSocSnapshot` and deleted/omitted in
 * the same transaction so `SiteCalendarTripForecast` holds only the rolling 10-day forecast.
 */
export async function replaceSiteTripForecasts(
    db: Pool,
    memberId: string | undefined,
    siteId: string,
    basis: SiteForecastBasis,
    forecasts: readonly SubscriptionForecast[],
    pruning?: { now: Date; cars: readonly VehiclePruneCar[] },
): Promise<Map<string, TripForecast[]> | null> {
    return withLockedCalendars<Map<string, TripForecast[]> | null>(db, siteId, 'active', async (client, feeds, earliestCreated) => {
        const ownedIds = new Set(feeds.map(row => row.id));
        const current = await readForecastBasis(client, siteId, memberId);
        if (!matchesForecastBasis(current, basis)) {
            return { value: null, rollback: true };
        }

        if (pruning) {
            const plannedFinished: FinishedTripForDeduction[] = [];
            for (const forecast of forecasts) {
                if (!ownedIds.has(forecast.subscriptionId) || !forecast.trips) continue;
                for (const trip of forecast.trips) {
                    if (trip.end.epochMilliseconds <= pruning.now.getTime()) {
                        plannedFinished.push({
                            eventUidHash: trip.eventUidHash,
                            vehicleJobId: trip.vehicleJobId,
                            startAt: new Date(trip.start.epochMilliseconds),
                            endAt: new Date(trip.end.epochMilliseconds),
                            estimatedWallKwh: trip.estimatedWallKwh,
                            returnWallKwh: trip.returnWallKwh,
                            excluded: trip.excluded,
                            skipReason: trip.skipReason,
                        });
                    }
                }
            }
            await pruneAndDeductInTx(client, siteId, pruning.now, pruning.cars, earliestCreated, plannedFinished);
        }

        // After pruning, an event spanning a prior deduction may be an extension
        // of an already consumed trip. Only carry it forward if it was still live
        // in this subscription. Never keep a ledger of completed appointments.
        const driftAt = new Map<string, number>();
        const stillLive = new Map<string, Set<string>>();
        if (pruning && forecasts.some(f => f.trips?.some(t =>
            t.start.epochMilliseconds < pruning.now.getTime() && t.end.epochMilliseconds > pruning.now.getTime()))) {
            const estimates = await client.query<{ vehicle_job_id: string; recorded_at: Date }>(
                `SELECT vehicle_job_id, max(recorded_at) AS recorded_at FROM "VehicleSocSnapshot"
                 WHERE site_id = $1 AND source = 'estimated_drift' GROUP BY vehicle_job_id`, [siteId],
            );
            for (const row of estimates.rows) driftAt.set(row.vehicle_job_id, row.recorded_at.getTime());
            const live = await client.query<{ subscription_id: string; vehicle_job_id: string; event_uid_hash: string }>(
                `SELECT subscription_id, vehicle_job_id, event_uid_hash FROM "SiteCalendarTripForecast"
                 WHERE site_id = $1 AND end_at > $2`, [siteId, pruning.now],
            );
            for (const row of live.rows) {
                const keys = stillLive.get(row.subscription_id) ?? new Set<string>();
                keys.add(tripKey({ vehicleJobId: row.vehicle_job_id, eventUidHash: row.event_uid_hash }));
                stillLive.set(row.subscription_id, keys);
            }
        }

        const stored = new Map<string, TripForecast[]>();
        for (const { subscriptionId, trips, fetch } of forecasts) {
            if (!ownedIds.has(subscriptionId)) continue;
            // In the same transaction, so an edit committed after this cannot be overwritten by
            // a stale "parsed today" (which would let 304s keep an outdated plan).
            if (fetch) await writeFetchRecord(client, subscriptionId, fetch);
            if (trips === null) {
                await client.query(
                    'DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1 AND NOT excluded',
                    [subscriptionId],
                );
            } else {
                const activeTrips = pruning
                    ? trips.filter(trip => trip.end.epochMilliseconds > pruning.now.getTime()
                        && (trip.start.epochMilliseconds >= (driftAt.get(trip.vehicleJobId) ?? -Infinity)
                            || stillLive.get(subscriptionId)?.has(tripKey(trip))))
                    : trips;
                await client.query('DELETE FROM "SiteCalendarTripForecast" WHERE subscription_id = $1', [subscriptionId]);
                await insertTrips(client, siteId, subscriptionId, activeTrips);
            }
            const res = await client.query<RawTripRow>(
                `SELECT ${TRIP_COLUMNS} FROM "SiteCalendarTripForecast"
                 WHERE subscription_id = $1 ORDER BY start_at, vehicle_job_id`,
                [subscriptionId],
            );
            stored.set(subscriptionId, res.rows.map(mapTrip));
        }
        return { value: stored };
    });
}
