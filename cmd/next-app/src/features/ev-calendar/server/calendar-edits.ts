import type { Pool } from 'pg';
import type { IgnoredLocation } from '../contracts/calendar';
import { withSiteEditLock } from './calendar-transaction';
import { validateLabel, EvCalendarValidationError, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH } from './calendar-validation';
import { locationHash } from './calendar-trips';

interface PlaceRow { id: string | number; label: string; created_at: Date }

function mapPlace(row: PlaceRow): IgnoredLocation {
    return { id: Number(row.id), label: row.label, createdAt: row.created_at.toISOString() };
}

export interface TripPatch { excluded?: boolean; chainOverride?: boolean | null }

export class CalendarEdits {
    constructor(private readonly db: Pool, private readonly clock: () => Date, private readonly memberId?: string) {}

    // Resolve the owned row before waiting for a sync. The stable key survives row replacement.
    private async ownedTrip(siteId: string, tripId: number) {
        const { rows } = await this.db.query<{
            subscription_id: string; event_uid_hash: string; vehicle_job_id: string; location_hash: string;
        }>(
            `SELECT subscription_id, event_uid_hash, vehicle_job_id, location_hash
             FROM "SiteCalendarTripForecast"
             WHERE site_id = $1 AND id = $2 AND end_at > $3
               AND subscription_id IN (SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 AND created_by_user_id = $4)`,
            [siteId, tripId, this.clock(), this.memberId],
        );
        return rows.at(0);
    }

    async updateTrip(siteId: string, tripId: number, patch: TripPatch): Promise<boolean> {
        if (patch.excluded === undefined && patch.chainOverride === undefined) return false;
        const key = await this.ownedTrip(siteId, tripId);
        if (!key) return false;
        return withSiteEditLock(this.db, this.memberId, siteId, async client => {
            const res = await client.query(
                `UPDATE "SiteCalendarTripForecast"
                 SET excluded = COALESCE($5::boolean, excluded),
                     distance_miles = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE distance_miles END,
                     estimated_wall_kwh = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE estimated_wall_kwh END,
                     return_wall_kwh = CASE WHEN excluded AND $5 IS FALSE THEN NULL ELSE return_wall_kwh END,
                     chain_override = CASE WHEN $6::boolean THEN $7::boolean ELSE chain_override END,
                     chained_from_previous = COALESCE($7, chained_from_previous),
                     updated_at = now()
                 WHERE site_id = $1 AND subscription_id = $2 AND event_uid_hash = $3 AND vehicle_job_id = $4`,
                [siteId, key.subscription_id, key.event_uid_hash, key.vehicle_job_id,
                    patch.excluded ?? null, patch.chainOverride !== undefined, patch.chainOverride ?? null],
            );
            return (res.rowCount ?? 0) > 0;
        });
    }

    /** Ignores a place by raw LOCATION text (hashed here; the text is not stored). */
    async addIgnoredLocation(siteId: string, location: string, label: string): Promise<IgnoredLocation> {
        if (!location.trim()) throw new EvCalendarValidationError('Enter a location to ignore.');
        return this.insertIgnored(siteId, locationHash(siteId, location), label);
    }

    /** Ignores the place a forecast trip goes to; null when the trip is gone. */
    async ignoreTripLocation(siteId: string, tripId: number, label: string): Promise<IgnoredLocation | null> {
        const trip = await this.ownedTrip(siteId, tripId);
        return trip ? this.insertIgnored(siteId, trip.location_hash, label) : null;
    }

    private async insertIgnored(siteId: string, hash: string, rawLabel: string): Promise<IgnoredLocation> {
        const label = validateLabel(rawLabel, MAXIMUM_IGNORED_LOCATION_LABEL_LENGTH, 'place name');
        const res = await withSiteEditLock(this.db, this.memberId, siteId, client => client.query<PlaceRow>(
            `INSERT INTO "SiteIgnoredLocation" (site_id, normalized_location_hash, label, created_by_user_id)
             VALUES ($1, $2, $3, $4)
             ON CONFLICT (site_id, created_by_user_id, normalized_location_hash) DO UPDATE SET label = EXCLUDED.label
             RETURNING id, label, created_at`,
            [siteId, hash, label, this.memberId],
        ));
        return mapPlace(res.rows[0]);
    }

    async listIgnoredLocations(siteId: string): Promise<IgnoredLocation[]> {
        const res = await this.db.query<PlaceRow>(
            'SELECT id, label, created_at FROM "SiteIgnoredLocation" WHERE site_id = $1 AND created_by_user_id = $2 ORDER BY label, id',
            [siteId, this.memberId],
        );
        return res.rows.map(mapPlace);
    }

    async removeIgnoredLocation(siteId: string, id: number): Promise<boolean> {
        const res = await withSiteEditLock(this.db, this.memberId, siteId, client =>
            client.query('DELETE FROM "SiteIgnoredLocation" WHERE site_id = $1 AND id = $2 AND created_by_user_id = $3', [siteId, id, this.memberId]));
        return (res.rowCount ?? 0) > 0;
    }
}
