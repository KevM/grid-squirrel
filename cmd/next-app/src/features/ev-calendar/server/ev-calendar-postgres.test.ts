import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { readdir, readFile } from 'node:fs/promises';
import { Temporal } from '@js-temporal/polyfill';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { SmartShiftJobsRepo } from '@/features/load-planning/server/jobs-repo';
import { runCalendarRetention } from './calendar-retention';
import { locationHash } from './calendar-trips';
import { EvCalendarRepo } from './ev-calendar-repo';
import { CalendarUrlError } from './ics-fetch';
import type { PlannedTrip } from './trip-chainer';
import { readVehicleSnapshots, VehicleSocRepo } from './vehicle-soc-repo';

const KEY = Buffer.alloc(32, 7).toString('base64');
const TABLES = [
    'SiteCalendarSubscription',
    'SiteCalendarReturn',
    'SiteCalendarTripForecast',
    'SiteIgnoredLocation',
    'VehicleSocSnapshot',
    'SiteDetectedChargeDismissal',
];

async function applyMigration(pool: Pool, suffix: string): Promise<void> {
    const file = (await readdir('db-migrations')).find(name => name.endsWith(suffix));
    if (!file) throw new Error(`${suffix} migration missing`);
    const sql = await readFile(`db-migrations/${file}`, 'utf8');
    await pool.query(sql);
    await pool.query(sql); // idempotent
}

function planned(eventUidHash: string, overrides: Partial<PlannedTrip> = {}): PlannedTrip {
    const start = overrides.start ?? Temporal.ZonedDateTime.from('2026-12-08T09:00:00-08:00[America/Los_Angeles]');
    const end = overrides.end ?? start.add({ hours: 1 });
    return {
        subscriptionId: 'from-sync', vehicleJobId: 'ioniq', eventUidHash, localDate: '2026-12-08',
        start, end, departAt: overrides.departAt ?? start, returnAt: overrides.returnAt ?? end,
        displayTitle: 'Soccer', locationHash: 'loc-hash', distanceMiles: 12.5, estimatedWallKwh: 3.97,
        returnWallKwh: null,
        chainedFromPrevious: false, excluded: false, skipReason: null, ...overrides,
    };
}

describe.skipIf(!safeSocket)('EV calendar storage (isolated PostgreSQL)', () => {
    let pool: Pool;
    let repo: EvCalendarRepo;
    /** Replaces one calendar's trips against the site's current basis, as a sync would. */
    const replace = async (siteId: string, subscriptionId: string, trips: PlannedTrip[] | null) =>
        (await repo.replaceSiteTripForecasts(siteId, await repo.forecastBasis(siteId), [{ subscriptionId, trips }]))?.get(subscriptionId) ?? [];
    let soc: VehicleSocRepo;
    const savedKeys = process.env.TOKEN_ENCRYPTION_KEYS;

    beforeAll(async () => {
        process.env.TOKEN_ENCRYPTION_KEYS = `k1:${KEY}`;
        pool = await createActivityTestDatabase('ev_calendar');
        await pool.query(`
            ALTER TABLE "User" ADD COLUMN IF NOT EXISTS email text, ADD COLUMN IF NOT EXISTS tesla_email text;
            ALTER TABLE "Site" ADD COLUMN IF NOT EXISTS timezone text NOT NULL DEFAULT 'America/Los_Angeles';
            CREATE TABLE IF NOT EXISTS "SiteMember" (
              site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
              user_id text NOT NULL REFERENCES "User"(id) ON DELETE CASCADE,
              access_suspended_at timestamptz,
              PRIMARY KEY (site_id, user_id)
            );
            CREATE TABLE "SiteSolarLayout" (site_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
              latitude double precision, longitude double precision, location_set_at timestamptz);
            INSERT INTO "User" (id, email, tesla_email) VALUES
              ('u1', 'owner@example.com', 'profile@example.com'), ('u2', 'other@example.com', NULL);
            INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1'), ('s2', 'u2');
            INSERT INTO "SiteMember" (site_id, user_id) VALUES ('s1', 'u1'), ('s2', 'u2');
        `);
        await applyMigration(pool, '_add_site_load_profile.sql');
        await applyMigration(pool, '_add_calendar_ev_forecast.sql');
        await pool.query(`INSERT INTO "SiteCalendarSubscription"
            (id, site_id, created_by_user_id, label, encrypted_url, url_host, tagged_only)
            VALUES ('legacy', 's1', 'u1', 'Work', 'opaque', 'example.org', true)`);
        await applyMigration(pool, '_calendar_color_and_matched_tags.sql');
        const migrated = await pool.query(`SELECT label, tagged_only, color, matched_tags
            FROM "SiteCalendarSubscription" WHERE id = 'legacy'`);
        expect(migrated.rows).toEqual([{ label: 'Work', tagged_only: true, color: 'gray', matched_tags: null }]);
        await applyMigration(pool, '_add_ev_detected_charge_dismissal.sql');
        await applyMigration(pool, '_add_trip_travel_boundaries.sql');
        await applyMigration(pool, '_add_vehicle_soc_unclamped.sql');
        await applyMigration(pool, '_add_trip_return_wall_kwh.sql');
        await applyMigration(pool, '_add_trip_chain_override.sql');
        await applyMigration(pool, '_add_processed_calendar_trips.sql');
        await applyMigration(pool, '_vehicle_unavailable_until.sql');
        await applyMigration(pool, '_calendar_return_owners.sql');
        await applyMigration(pool, '_mark_calendar_trips_after_home_move.sql');
        await pool.query(`
            ALTER TABLE "SiteCalendarTripForecast" ADD COLUMN prune_retry_at timestamptz;
            ALTER TABLE "SiteIgnoredLocation" ADD COLUMN created_by_user_id text;
            ALTER TABLE "SiteIgnoredLocation" DROP CONSTRAINT "SiteIgnoredLocation_site_id_normalized_location_hash_key";
            CREATE UNIQUE INDEX ignored_place_owner ON "SiteIgnoredLocation"(site_id, created_by_user_id, normalized_location_hash);
        `);
        repo = new EvCalendarRepo(pool, () => new Date('2026-12-06T00:00:00Z'), 'u1');
        soc = new VehicleSocRepo(pool);
    });

    afterAll(async () => {
        process.env.TOKEN_ENCRYPTION_KEYS = savedKeys;
        await pool?.end();
    });

    beforeEach(async () => {
        await pool.query(`DELETE FROM "SiteMember" WHERE site_id='s1' AND user_id='u2'`);
        await pool.query('TRUNCATE "SiteDetectedChargeDismissal", "SiteSolarLayout", "SiteCalendarSubscription", "SiteIgnoredLocation", "VehicleSocSnapshot", "SiteProcessedCalendarTrip", "SiteLoadProfile" CASCADE');
        await pool.query(`
            INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings)
            VALUES ('ioniq', 's1', 'Ioniq 5', 'car', 30, 4, '{"capacityKwh":77}'),
                   ('m3', 's1', 'Model 3', 'car', 30, 4, '{"capacityKwh":60}'),
                   ('dishes', 's1', 'Dishes', 'appliance', 5, 2, NULL)
        `);
    });

    it('preserves colors across old clients and replaces tags only on successful parses', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        expect(sub).toMatchObject({ color: 'gray', matchedTags: null });
        await repo.updateSubscription('s1', sub.id, { color: 'pink' });
        await repo.updateSubscription('s1', sub.id, { label: 'B' });
        const other = new EvCalendarRepo(pool, undefined, 'u2');
        expect(await other.updateSubscription('s1', sub.id, { color: 'gold' })).toBeNull();
        const fetchedAt = new Date();
        await repo.recordFetch(sub.id, { status: 'ok', fetchedAt, matchedTags: ['m3'] });
        expect(await other.listSubscriptions('s1')).toEqual([]);
        expect(await repo.forecastSubscriptions('s1', 'u1')).toEqual({ hasCalendars: true, visible: await repo.listSubscriptions('s1') });
        expect(await other.forecastSubscriptions('s1', 'u2')).toEqual({ hasCalendars: true, visible: [] });
        expect(await repo.forecastSubscriptions('s1')).toEqual({ hasCalendars: true, visible: [] });
        await repo.recordFetch(sub.id, { status: 'not_modified', fetchedAt });
        await repo.recordFetch(sub.id, { status: 'fetch_failed', fetchedAt });
        expect(await repo.listSubscriptions('s1')).toMatchObject([{ color: 'pink', label: 'B', matchedTags: ['m3'] }]);
        await repo.recordFetch(sub.id, { status: 'ok', fetchedAt, matchedTags: [] });
        expect(await repo.listSubscriptions('s1')).toMatchObject([{ matchedTags: [] }]);
    });

    it('pauses only the suspended owner, rejects stale work and still expires their trips', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        const trip = planned('suspended');
        trip.returnAt = trip.end.add({ minutes: 45 });
        await replace('s1', sub.id, [trip]);
        const basis = await repo.forecastBasis('s1');
        const aggregate = new EvCalendarRepo(pool, () => new Date('2026-12-06T00:00:00Z'));
        const suspend = (value: boolean) => pool.query(`UPDATE "SiteMember"
            SET access_suspended_at=CASE WHEN $1 THEN now() END WHERE site_id='s1' AND user_id='u1'`, [value]);
        try {
            await suspend(true);
            expect((await repo.listSubscriptionsForSync('s1')).length).toBe(0);
            expect((await aggregate.listSubscriptions('s1')).length).toBe(0);
            expect(await aggregate.forecastSubscriptions('s1', 'u1')).toEqual({ hasCalendars: false, visible: [] });
            expect((await aggregate.listTripForecasts('s1')).length).toBe(0);
            const stale = await repo.replaceSiteTripForecasts('s1', basis, [{ subscriptionId: sub.id, trips: [] }]);
            expect(stale === null).toBe(true);
            await suspend(false);
            expect((await repo.listSubscriptionsForSync('s1')).length).toBe(1);
            expect((await aggregate.listTripForecasts('s1')).length).toBe(1);
            await suspend(true);
            const now = new Date(trip.end.epochMilliseconds + 1000);
            expect((await aggregate.vehicleUnavailability('s1', now)).size).toBe(0);
            await soc.record('s1', 'ioniq', {
                socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: new Date(trip.start.epochMilliseconds - 1000),
            });
            expect(await aggregate.pruneFinishedTrips('s1', now, [{
                jobId: 'ioniq', capacityKwh: 80, initialStateOfCharge: 80,
                driving: { efficiencyMiPerKwh: 3, chargingEfficiency: 0.8, calendarTags: [],
                    isDefaultCalendarCar: true, comfortFloorPct: 20, dailyBaselineMiles: 0 },
            }])).toBe(1);
            expect((await soc.latest('s1', 'ioniq'))?.socPct).toBe(80);
            expect((await aggregate.vehicleUnavailability('s1', now)).size).toBe(0);
            await suspend(false);
            expect((await aggregate.listSubscriptions('s1')).length).toBe(1);
            expect((await aggregate.listTripForecasts('s1')).length).toBe(0);
        } finally {
            await suspend(false);
        }
    });

    it('keeps routed trips visible without efficiency while a refresh is pending', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await replace('s1', sub.id, [planned('distance-only', { estimatedWallKwh: null })]);
        const now = new Date('2026-12-07T00:00:00Z');
        const trips = await repo.listTripForecasts('s1', undefined, now);
        expect(trips.length).toBe(1);
        expect(trips[0].distanceMiles).toBe(12.5);
        expect(trips[0].estimatedWallKwh).toBeCloseTo(12.5 / 3.3 / 0.9, 2);
        await repo.invalidateCarForecasts('s1', now);
        expect((await repo.listTripForecasts('s1', undefined, now)).length).toBe(1);
    });

    it('edits both fields together and distinguishes automatic chaining from an omitted override', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        const [trip] = await replace('s1', id, [planned('solo', { returnWallKwh: 1 })]);
        const read = async () => (await repo.listTripForecasts('s1'))[0];
        expect(await repo.updateTrip('s1', trip.id, { excluded: true, chainOverride: true })).toBe(true);
        expect(await read()).toMatchObject({ excluded: true, chainOverride: true, chainedFromPrevious: true });
        await repo.updateTrip('s1', trip.id, { chainOverride: false });
        expect(await read()).toMatchObject({ excluded: true, chainOverride: false, chainedFromPrevious: false });
        await repo.updateTrip('s1', trip.id, { excluded: false, chainOverride: null });
        const row = await pool.query(`SELECT excluded, chain_override, distance_miles, estimated_wall_kwh, return_wall_kwh
            FROM "SiteCalendarTripForecast" WHERE id = $1`, [trip.id]);
        expect(row.rows[0]).toEqual({
            excluded: false, chain_override: null, distance_miles: null, estimated_wall_kwh: null, return_wall_kwh: null,
        });
    });

    it('keeps excluded trips restorable without reusing estimates after another member edits the car', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        const [trip] = await replace('s1', sub.id, [planned('solo', { returnWallKwh: 1, chainOverride: false })]);
        expect(await repo.updateTrip('s1', trip.id, { excluded: true })).toBe(true);
        const other = new EvCalendarRepo(pool, undefined, 'u2');
        await other.invalidateCarForecasts('s1', new Date('2026-12-07T00:00:00Z'));
        const [excluded] = await repo.listTripForecasts('s1');
        expect(excluded.excluded).toBe(true);
        expect(excluded.chainOverride).toBe(false);
        expect(excluded.distanceMiles).toBeNull();
        expect(excluded.estimatedWallKwh).toBeNull();
        expect(excluded.returnWallKwh).toBeNull();
        expect(await repo.updateTrip('s1', trip.id, { excluded: false })).toBe(true);
        expect((await repo.listTripForecasts('s1')).length).toBe(0);
    });

    it('includes an in-flight home move in the initial route backfill', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude, location_set_at)
            VALUES ('s1', 43, -88, '2026-12-06')`);
        await replace('s1', id, [planned('before')]);
        await pool.query(`DROP TRIGGER mark_moved_calendar_trips ON "SiteSolarLayout";
            ALTER TABLE "SiteCalendarTripForecast" DROP COLUMN home_changed;
            UPDATE "SiteCalendarSubscription" SET last_parsed_at = now()`);
        const writer = await pool.connect();
        try {
            await writer.query('BEGIN');
            await writer.query(`UPDATE "SiteSolarLayout" SET latitude = 44, location_set_at = clock_timestamp();
                UPDATE "SiteCalendarSubscription" SET last_parsed_at = NULL`);
            const migration = applyMigration(pool, '_mark_calendar_trips_after_home_move.sql');
            try {
                await vi.waitFor(async () => {
                    const blocked = await writer.query(`SELECT 1 FROM pg_locks
                        WHERE relation = '"SiteSolarLayout"'::regclass AND NOT granted`);
                    expect(blocked.rowCount).toBeGreaterThan(0);
                }, { timeout: 3000 });
            } finally {
                await writer.query('COMMIT');
                await migration;
            }
        } finally {
            writer.release(true);
        }
        expect((await repo.listTripForecasts('s1'))[0].homeChanged).toBe(true);
    });

    it('backfills only unparsed pre-move routes and preserves later replacements on replay', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude, location_set_at)
            VALUES ('s1', 43, -88, '2026-12-06')`);
        await replace('s1', id, [planned('before'), planned('after')]);
        await pool.query(`ALTER TABLE "SiteCalendarTripForecast" DROP COLUMN home_changed;
            UPDATE "SiteCalendarTripForecast" SET created_at =
                CASE WHEN event_uid_hash = 'before' THEN '2026-12-05' ELSE '2026-12-07' END::timestamptz`);
        await applyMigration(pool, '_mark_calendar_trips_after_home_move.sql');
        const marked = async () => (await repo.listTripForecasts('s1')).filter(t => t.homeChanged).map(t => t.eventUidHash);
        expect(await marked()).toEqual(['before']);
        await replace('s1', id, [planned('fresh')]);
        await pool.query(`UPDATE "SiteSolarLayout" SET location_set_at = clock_timestamp()`);
        await applyMigration(pool, '_mark_calendar_trips_after_home_move.sql');
        expect(await marked()).toEqual([]);
    });

    it('keeps routes through edits but marks them until replaced after a move', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude) VALUES ('s1', 43, -88)`);
        const trips = await replace('s1', id, [planned('one'), planned('two')]);
        await pool.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = now()');
        await repo.updateTrip('s1', trips[0].id, { excluded: true });
        expect((await repo.listSubscriptions('s1'))[0].lastParsedAt).toBeNull();
        await pool.query(`UPDATE "SiteSolarLayout" SET latitude = 43 WHERE site_id = 's1'`);
        const read = () => repo.listTripForecasts('s1');
        expect((await read()).some(t => t.homeChanged)).toBe(false);
        await pool.query(`UPDATE "SiteSolarLayout" SET latitude = 44 WHERE site_id = 's1'`);
        expect((await read()).map(t => t.homeChanged)).toEqual([true, true]);
        await repo.invalidateCarForecasts('s1', new Date('2026-12-06'));
        expect((await read()).find(t => !t.excluded)?.homeChanged).toBe(true);
        await replace('s1', id, [planned('two')]);
        expect((await read())[0].homeChanged).toBeFalsy();
        await pool.query(`UPDATE "SiteSolarLayout" SET latitude = NULL, longitude = NULL WHERE site_id = 's1'`);
        expect((await read())[0].homeChanged).toBe(true);
    });

    it('recalculates each car with its own efficiency and preserves the return share', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await replace('s1', sub.id, ['ioniq', 'm3'].map(vehicleJobId => planned(vehicleJobId, {
            vehicleJobId, distanceMiles: 20, estimatedWallKwh: 8, returnWallKwh: 2,
        })));
        await pool.query(`UPDATE "SiteLoadProfile"
            SET car_settings = car_settings || jsonb_build_object('chargingEfficiency', 0.8,
                'efficiencyMiPerKwh', CASE WHEN id = 'ioniq' THEN 2.5 ELSE 5 END)
            WHERE site_id = 's1' AND kind = 'car'`);
        await repo.invalidateCarForecasts('s1', new Date('2026-12-07'));
        const trips = await repo.listTripForecasts('s1');
        expect(trips.map(t => [t.vehicleJobId, t.estimatedWallKwh, t.returnWallKwh])).toEqual([
            ['ioniq', 10, 2.5], ['m3', 5, 1.25],
        ]);
    });

    it('recalculates saved routes for both owners and rejects in-flight stale plans', async () => {
        const other = new EvCalendarRepo(pool, undefined, 'u2');
        const first = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await pool.query(`INSERT INTO "SiteMember" (site_id,user_id) VALUES ('s1','u2') ON CONFLICT DO NOTHING`);
        const second = await other.createSubscription('s1', { url: 'https://b.example/x.ics', label: 'B', createdByUserId: 'u2' });
        await replace('s1', first.id, [planned('one')]);
        await replace('s1', second.id, [planned('two', { chainOverride: true })]);
        await pool.query(`UPDATE "SiteLoadProfile" SET car_settings = '{"capacityKwh":77,"efficiencyMiPerKwh":2.5,"chargingEfficiency":0.8}' WHERE id = 'ioniq'`);
        await pool.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = now()');
        const prior = await repo.forecastBasis('s1');
        await pool.query('UPDATE "SiteCalendarSubscription" SET updated_at = clock_timestamp() WHERE id = $1', [second.id]);
        expect((await repo.forecastBasis('s1')).calendars === prior.calendars).toBe(true);
        const now = new Date('2026-12-07T00:00:00Z');
        await repo.invalidateCarForecasts('s1', now);
        const stale = await repo.replaceSiteTripForecasts('s1', prior, [{ subscriptionId: first.id, trips: [planned('one')] }]);
        expect(stale === null).toBe(true);
        for (const owner of [repo, other]) {
            expect((await owner.listSubscriptions('s1'))[0].lastStatus).toBe('pending');
            expect((await owner.listSubscriptions('s1'))[0].lastParsedAt).toBeNull();
            const trips = await owner.listTripForecasts('s1', undefined, now);
            expect(trips.length).toBe(1);
            expect(trips[0].estimatedWallKwh).toBe(6.25);
            expect(trips[0].homeChanged).toBeFalsy();
        }
        expect((await other.forecastBasis('s1')).chainOverrides?.size).toBe(1);
        expect((await repo.forecastBasis('s1')).calendars === prior.calendars).toBe(false);
    });

    it.each([false, true])('ignores pre-move energy and return time on expiry (fresh route: %s)', async fresh => {
        const { id } = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await soc.record('s1', 'ioniq', {
            socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: new Date('2026-12-07T08:00:00Z'),
        });
        const trip = planned('drive', { estimatedWallKwh: 10 });
        trip.returnAt = trip.end.add({ minutes: 45 });
        await replace('s1', id, [trip]);
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude) VALUES ('s1', 43, -88)`);
        const now = new Date(trip.end.epochMilliseconds + 1000);
        const cars = [{
            jobId: 'ioniq', capacityKwh: 77, initialStateOfCharge: 80,
            driving: { efficiencyMiPerKwh: null, chargingEfficiency: 0.9, calendarTags: [],
                isDefaultCalendarCar: true, comfortFloorPct: 20, dailyBaselineMiles: 0 },
        }];
        expect.soft((await repo.vehicleUnavailability('s1', now)).has('ioniq')).toBe(false);
        if (fresh) {
            await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [
                { subscriptionId: id, trips: [planned('drive', { estimatedWallKwh: 4 })] },
            ], { now, cars });
        } else {
            await repo.pruneFinishedTrips('s1', now, cars);
        }
        expect.soft((await repo.vehicleUnavailability('s1', now)).has('ioniq')).toBe(false);
        expect((await soc.latest('s1', 'ioniq'))?.socPct).toBeCloseTo(fresh ? 80 - 4 * 0.9 / 77 * 100 : 80);
        expect(await repo.listTripForecasts('s1')).toHaveLength(0);
    });

    it('deducts another member’s saved drive and preserves their return after a car edit', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/x.ics', label: 'A', createdByUserId: 'u1' });
        await soc.record('s1', 'ioniq', {
            socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: new Date('2026-12-07T08:00:00Z'),
        });
        const trip = planned('drive', { estimatedWallKwh: 10, returnWallKwh: 4 });
        trip.returnAt = trip.end.add({ minutes: 45 });
        await replace('s1', sub.id, [trip]);
        const other = new EvCalendarRepo(pool, undefined, 'u2');
        await other.invalidateCarForecasts('s1', new Date(trip.start.epochMilliseconds));
        const now = new Date(trip.end.epochMilliseconds + 1000);
        await other.pruneFinishedTrips('s1', now, [{
            jobId: 'ioniq', capacityKwh: 77, initialStateOfCharge: 80,
            driving: { efficiencyMiPerKwh: null, chargingEfficiency: 0.9, calendarTags: [],
                isDefaultCalendarCar: true, comfortFloorPct: 20, dailyBaselineMiles: 0 },
        }]);
        // The saved 12.5-mile route replaces the stale 10 kWh estimate after the edit.
        const wallKwh = Math.round(12.5 / 3.3 / 0.9 * 100) / 100;
        expect((await soc.latest('s1', 'ioniq'))?.socPct).toBeCloseTo(80 - wallKwh * 0.9 / 77 * 100);
        expect((await other.vehicleUnavailability('s1', now)).get('ioniq')?.getTime()).toBe(trip.returnAt.epochMilliseconds);
    });

    it('excludes a suspended owner’s pruned return while keeping another driver’s earlier return', async () => {
        await pool.query(`INSERT INTO "SiteMember" VALUES ('s1','u2')`);
        const other = new EvCalendarRepo(pool, () => new Date('2026-12-06T00:00:00Z'), 'u2');
        const first = await repo.createSubscription('s1', { url: 'https://a.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const second = await other.createSubscription('s1', { url: 'https://b.example/b.ics', label: 'B', createdByUserId: 'u2' });
        const a = planned('first'), b = planned('second');
        a.returnAt = a.end.add({ minutes: 15 });
        b.returnAt = b.end.add({ minutes: 45 });
        await replace('s1', first.id, [a]);
        await other.replaceSiteTripForecasts('s1', await other.forecastBasis('s1'), [{ subscriptionId: second.id, trips: [b] }]);
        const now = new Date(a.end.epochMilliseconds + 1000);
        await repo.pruneFinishedTrips('s1', now, []);
        const arrival = async () => (await repo.vehicleUnavailability('s1', now)).get('ioniq')?.getTime();
        expect(await arrival()).toBe(b.returnAt.epochMilliseconds);
        await pool.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='u2' AND site_id='s1'`);
        expect(await arrival()).toBe(a.returnAt.epochMilliseconds);
        const firstArrival = a.returnAt.epochMilliseconds;
        expect((await repo.vehicleUnavailability('s1', new Date(firstArrival))).size).toBe(0);
        expect((await runCalendarRetention(pool, () => firstArrival)).failed).toBe(0);
        expect((await pool.query('SELECT 1 FROM "SiteCalendarReturn"')).rowCount).toBe(1);
        await pool.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE user_id='u2' AND site_id='s1'`);
        expect(await arrival()).toBe(b.returnAt.epochMilliseconds);
        expect((await runCalendarRetention(pool, () => b.returnAt.epochMilliseconds)).clearedReturns).toBe(1);
        expect((await pool.query('SELECT 1 FROM "SiteCalendarReturn"')).rowCount).toBe(0);
    });

    it('keeps the next expiry when pruning holds a due car lock during cleanup', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const now = Date.UTC(2026, 11, 8);
        await pool.query(`UPDATE "SiteLoadProfile" SET vehicle_unavailable_until=$1 WHERE id='ioniq'`, [new Date(now)]);
        const writer = await pool.connect();
        try {
            await writer.query('BEGIN');
            await writer.query(`UPDATE "SiteLoadProfile" SET vehicle_unavailable_until=vehicle_unavailable_until WHERE id='ioniq'`);
            await writer.query(`INSERT INTO "SiteCalendarReturn" (site_id, vehicle_job_id, subscription_id, available_at)
                VALUES ('s1','ioniq',$1,$2)`, [sub.id, new Date(now + 60000)]);
            expect((await runCalendarRetention(pool, () => now)).clearedReturns).toBe(0);
            await writer.query('COMMIT');
            expect((await runCalendarRetention(pool, () => now)).clearedReturns).toBe(1);
            expect((await pool.query(`SELECT 1 FROM "SiteLoadProfile" WHERE id='ioniq' AND vehicle_unavailable_until IS NOT NULL`)).rowCount).toBe(1);
            await runCalendarRetention(pool, () => now + 60000);
            expect((await pool.query('SELECT 1 FROM "SiteCalendarReturn"')).rowCount).toBe(0);
        } finally {
            await writer.query('ROLLBACK');
            writer.release();
        }
    });

    it('skips a return locked by pruning and keeps the car due until the next sweep', async () => {
        const sub = await repo.createSubscription('s1', { url: 'https://a.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const now = Date.UTC(2026, 11, 8);
        await pool.query(`UPDATE "SiteLoadProfile" SET vehicle_unavailable_until=$1 WHERE id='ioniq'`, [new Date(now)]);
        await pool.query(`INSERT INTO "SiteCalendarReturn" (site_id, vehicle_job_id, subscription_id, available_at)
            VALUES ('s1','ioniq',$1,$2)`, [sub.id, new Date(now)]);
        const writer = await pool.connect();
        try {
            await writer.query('BEGIN');
            await writer.query(`UPDATE "SiteCalendarReturn" SET available_at=available_at + interval '1 minute'`);
            const sweep = runCalendarRetention(pool, () => now);
            const finished = await Promise.race([sweep.then(result => result.failed === 0),
                new Promise<boolean>(resolve => setTimeout(() => resolve(false), 1000))]);
            expect(finished).toBe(true);
            expect((await writer.query(`SELECT 1 FROM "SiteLoadProfile" WHERE id='ioniq' AND vehicle_unavailable_until <= $1`,
                [new Date(now)])).rowCount).toBe(1);
        } finally {
            await writer.query('ROLLBACK');
            writer.release();
        }
        await runCalendarRetention(pool, () => now);
        expect((await pool.query('SELECT 1 FROM "SiteCalendarReturn"')).rowCount).toBe(0);
    });

    it('enables RLS and grants only service_role on every new table', async () => {
        for (const table of TABLES) {
            const rls = await pool.query<{ rowsecurity: boolean }>(
                `SELECT rowsecurity FROM pg_tables WHERE schemaname = 'public' AND tablename = $1`, [table]);
            expect(rls.rows[0]?.rowsecurity, table).toBe(true);
            const grants = await pool.query<{ grantee: string }>(
                `SELECT DISTINCT grantee FROM information_schema.role_table_grants
                 WHERE table_schema = 'public' AND table_name = $1 AND grantee IN ('anon', 'authenticated', 'service_role')`, [table]);
            expect(grants.rows.map(r => r.grantee), table).toEqual(['service_role']);
        }
    });

    it('stores the .ics URL encrypted and only decrypts it for sync', async () => {
        const created = await repo.createSubscription('s1', {
            url: 'webcal://calendar.example.com/private-abc123/basic.ics', label: ' Family ', createdByUserId: 'u1',
        });
        expect(created).toMatchObject({ siteId: 's1', label: 'Family', urlHost: 'calendar.example.com', taggedOnly: false, maxRoundTripMiles: 300 });
        expect(JSON.stringify(created)).not.toContain('private-abc123');

        const raw = await pool.query<{ encrypted_url: string }>('SELECT encrypted_url FROM "SiteCalendarSubscription"');
        expect(raw.rows[0].encrypted_url).toMatch(/^enc:v1:k1:/);
        expect(raw.rows[0].encrypted_url).not.toContain('private-abc123');

        const forSync = await repo.listSubscriptionsForSync('s1');
        expect(forSync.map(s => s.url)).toEqual(['https://calendar.example.com/private-abc123/basic.ics']);
        expect(await repo.listSubscriptionsForSync('s2')).toEqual([]);
        expect(JSON.stringify(await repo.listSubscriptions('s1'))).not.toContain('private-abc123');

        // A ciphertext moved onto another row no longer decrypts.
        const other = await repo.createSubscription('s1', { url: 'https://b.example/x.ics', label: 'Work', createdByUserId: 'u1' });
        await pool.query('UPDATE "SiteCalendarSubscription" SET encrypted_url = $1 WHERE id = $2', [raw.rows[0].encrypted_url, other.id]);
        await expect(repo.listSubscriptionsForSync('s1')).rejects.toThrow();
    });

    it('rejects unusable links and labels before storing anything', async () => {
        await expect(repo.createSubscription('s1', { url: 'http://x.example/a.ics', label: 'x', createdByUserId: 'u1' }))
            .rejects.toBeInstanceOf(CalendarUrlError);
        await expect(repo.createSubscription('s1', { url: 'https://10.0.0.1/a.ics', label: 'x', createdByUserId: 'u1' }))
            .rejects.toBeInstanceOf(CalendarUrlError);
        await expect(repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: ' ', createdByUserId: 'u1' }))
            .rejects.toThrow('Calendar name');
        expect(await repo.listSubscriptions('s1')).toEqual([]);
    });

    it('updates settings and records fetches, keeping validators on 304', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        expect(await repo.updateSubscription('s1', id, { taggedOnly: true, maxRoundTripMiles: 120 }))
            .toMatchObject({ taggedOnly: true, maxRoundTripMiles: 120, label: 'Family' });
        expect(await repo.updateSubscription('s2', id, { label: 'Nope' })).toBeNull();

        const fetchedAt = new Date('2026-12-07T18:00:00Z');
        await repo.recordFetch(id, { status: 'ok', fetchedAt, parsedAt: fetchedAt, etag: '"v1"', lastModified: 'Mon' });
        await repo.recordFetch(id, { status: 'not_modified', fetchedAt: new Date('2026-12-07T19:00:00Z') });
        const [sync] = await repo.listSubscriptionsForSync('s1');
        expect(sync).toMatchObject({
            etag: '"v1"', lastModified: 'Mon', lastStatus: 'not_modified',
            lastParsedAt: '2026-12-07T18:00:00.000Z', lastFetchedAt: '2026-12-07T19:00:00.000Z',
        });
    });

    it('reads the site zone and home location from solar setup', async () => {
        expect(await repo.getSiteContext('s1')).toEqual({
            timeZone: 'America/Los_Angeles', home: null, memberEmails: ['owner@example.com'],
        });
        await pool.query(`INSERT INTO "SiteSolarLayout" (site_id, latitude, longitude) VALUES ('s1', 37.44, -122.14)`);
        expect(await repo.getSiteContext('s1')).toEqual({
            timeZone: 'America/Los_Angeles', home: { latitude: 37.44, longitude: -122.14 }, memberEmails: ['owner@example.com'],
        });
        expect(await repo.getSiteContext('missing')).toBeNull();
    });

    it('replaces a forecast, keeps user exclusions, and drops trips for non-car or missing jobs', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const first = await replace('s1', id, [
            planned('e1'),
            planned('e2', { vehicleJobId: 'm3', distanceMiles: null, estimatedWallKwh: null, skipReason: 'over_driving_limit' }),
            planned('e3', { vehicleJobId: 'dishes' }),
            planned('e4', { vehicleJobId: 'gone' }),
        ]);
        expect(first.map(t => [t.eventUidHash, t.vehicleJobId, t.date, t.distanceMiles, t.skipReason])).toEqual([
            ['e1', 'ioniq', '2026-12-08', 12.5, null],
            ['e2', 'm3', '2026-12-08', null, 'over_driving_limit'],
        ]);
        expect(first[0].startAt).toBe('2026-12-08T17:00:00.000Z');

        const before = await repo.forecastBasis('s1');
        const e1 = first.find(t => t.eventUidHash === 'e1')!;
        expect(await repo.updateTrip('s1', e1.id, { excluded: true })).toBe(true);
        expect(await repo.updateTrip('s2', e1.id, { excluded: true })).toBe(false);
        expect((await repo.forecastBasis('s1')).excludedKeys).toEqual(new Set(['e1:ioniq']));

        // A plan made before the exclusion is refused, and nothing changes.
        expect(await repo.replaceSiteTripForecasts('s1', before, [{ subscriptionId: id, trips: [planned('e5')] }])).toBeNull();
        expect((await repo.listTripForecasts('s1')).map(t => t.eventUidHash)).toEqual(['e1', 'e2']);

        const second = await replace('s1', id, [
            planned('e1', { excluded: true, distanceMiles: null, estimatedWallKwh: null }),
            planned('e5'),
        ]);
        expect(second.map(t => [t.eventUidHash, t.excluded, t.distanceMiles])).toEqual([
            ['e1', true, null],
            ['e5', false, 12.5],
        ]);
        expect((await repo.listTripForecasts('s1', '2026-12-09'))).toEqual([]);

        // A calendar that failed to load loses its planned trips but keeps its exclusions.
        expect((await replace('s1', id, null)).map(t => [t.eventUidHash, t.excluded])).toEqual([['e1', true]]);
        // Another site's subscription id is never written through.
        expect(await repo.replaceSiteTripForecasts('s2', await repo.forecastBasis('s2'), [{ subscriptionId: id, trips: [planned('x')] }]))
            .toEqual(new Map());
    });

    it('refuses a plan made before a place was ignored or un-ignored', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const before = await repo.forecastBasis('s1');
        const gym = await repo.addIgnoredLocation('s1', 'Gym', 'Gym');
        expect(await repo.replaceSiteTripForecasts('s1', before, [{ subscriptionId: id, trips: [planned('e1')] }])).toBeNull();
        const withGym = await repo.forecastBasis('s1');
        await repo.removeIgnoredLocation('s1', gym.id);
        expect(await repo.replaceSiteTripForecasts('s1', withGym, [{ subscriptionId: id, trips: [planned('e1')] }])).toBeNull();
    });

    it('records the fetch with the trips, and any plan edit makes every calendar re-read and re-plan', async () => {
        const a = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const b = await repo.createSubscription('s1', { url: 'https://x.example/b.ics', label: 'B', createdByUserId: 'u1' });
        const fetchedAt = new Date('2026-12-07T18:00:00Z');
        const fetch = { status: 'ok' as const, fetchedAt, parsedAt: fetchedAt, etag: '"v1"', lastModified: null };
        const parsed = async () => (await repo.listSubscriptionsForSync('s1')).map(s => [s.label, s.lastParsedAt]);
        const syncBoth = async () => {
            const stored = await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [
                { subscriptionId: a.id, trips: [planned('a1')], fetch },
                { subscriptionId: b.id, trips: [planned('b1')], fetch },
            ]);
            expect(stored).not.toBeNull();
            expect(await parsed()).toEqual([['A', '2026-12-07T18:00:00.000Z'], ['B', '2026-12-07T18:00:00.000Z']]);
        };

        await syncBoth();
        const [a1] = await repo.listTripForecasts('s1');
        await repo.updateTrip('s1', a1.id, { excluded: true });
        expect(await parsed()).toEqual([['A', null], ['B', null]]);

        await syncBoth();
        await repo.addIgnoredLocation('s1', 'Gym', 'Gym');
        expect(await parsed()).toEqual([['A', null], ['B', null]]);

        await syncBoth();
        const settingsBasis = await repo.forecastBasis('s1');
        await repo.updateSubscription('s1', b.id, { maxRoundTripMiles: 50 });
        expect(await parsed()).toEqual([['A', null], ['B', null]]);
        // A plan made with the old settings is refused.
        expect(await repo.replaceSiteTripForecasts('s1', settingsBasis, [{ subscriptionId: a.id, trips: [], fetch }])).toBeNull();

        await syncBoth();
        const deleteBasis = await repo.forecastBasis('s1');
        await repo.deleteSubscription('s1', b.id);
        // A's trips may have been chained through B's stops.
        expect(await parsed()).toEqual([['A', null]]);
        expect(await repo.replaceSiteTripForecasts('s1', deleteBasis, [{ subscriptionId: a.id, trips: [], fetch }])).toBeNull();
    });

    it('makes exclusions wait for an in-flight forecast replacement', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const [trip] = await replace('s1', id, [planned('e1')]);
        const sync = await pool.connect();
        try {
            await sync.query('BEGIN');
            await sync.query('SELECT id FROM "SiteCalendarSubscription" WHERE site_id = $1 FOR UPDATE', ['s1']);
            let done = false;
            const exclusion = repo.updateTrip('s1', trip.id, { excluded: true }).then(result => { done = true; return result; });
            await new Promise(resolve => setTimeout(resolve, 150));
            expect(done).toBe(false);
            await sync.query('COMMIT');
            expect(await exclusion).toBe(true);
        } finally {
            sync.release();
        }
    });

    it('rolls back the forecast deletion when a replacement title exceeds 60 characters', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const [original] = await replace('s1', id, [planned('original')]);
        await expect(replace('s1', id, [planned('long', { displayTitle: 'x'.repeat(61) })])).rejects.toThrow();
        expect(await repo.listTripForecasts('s1', undefined, new Date('2026-12-07T00:00:00Z'))).toEqual([original]);
    });

    it('ignores places by salted hash, from raw text or from a trip', async () => {
        const { id } = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1' });
        const office = await repo.addIgnoredLocation('s1', '1 Office Park, Suite 2', 'Office');
        await repo.addIgnoredLocation('s1', '1 office park suite 2', 'Work');
        expect(await repo.listIgnoredLocations('s1')).toEqual([{ id: office.id, label: 'Work', createdAt: office.createdAt }]);
        expect((await repo.forecastBasis('s1')).ignoredBySubscription?.get(id)).toEqual(new Set([locationHash('s1', '1 Office Park, Suite 2')]));
        const stored = await pool.query('SELECT * FROM "SiteIgnoredLocation"');
        expect(JSON.stringify(stored.rows)).not.toMatch(/office park/i);

        const [trip] = await replace('s1', id, [planned('e1', { locationHash: 'trip-loc' })]);
        expect(await repo.ignoreTripLocation('s1', trip.id, 'Gym')).toMatchObject({ label: 'Gym' });
        expect(await repo.ignoreTripLocation('s2', trip.id, 'Gym')).toBeNull();
        expect((await repo.forecastBasis('s1')).ignoredBySubscription?.get(id)?.has('trip-loc')).toBe(true);
        expect(await repo.removeIgnoredLocation('s1', office.id)).toBe(true);
        expect(await repo.listIgnoredLocations('s1')).toHaveLength(1);
    });

    it('cascades: deleting a subscription drops its trips, deleting a car job drops its trips and charge history', async () => {
        const a = await repo.createSubscription('s1', { url: 'https://x.example/a.ics', label: 'A', createdByUserId: 'u1' });
        const b = await repo.createSubscription('s1', { url: 'https://x.example/b.ics', label: 'B', createdByUserId: 'u1' });
        await replace('s1', a.id, [planned('a1'), planned('a2', { vehicleJobId: 'm3' })]);
        await replace('s1', b.id, [planned('b1')]);
        await soc.record('s1', 'm3', { socPct: 55, source: 'manual', confidence: 'anchored', recordedAt: new Date() });

        expect(await repo.deleteSubscription('s2', a.id)).toBe(false);
        expect(await repo.deleteSubscription('s1', a.id)).toBe(true);
        expect((await repo.listTripForecasts('s1')).map(t => t.eventUidHash)).toEqual(['b1']);

        await new SmartShiftJobsRepo(pool).delete('s1', 'm3');
        expect(await soc.latest('s1', 'm3')).toBeNull();
        await pool.query(`DELETE FROM "Site" WHERE id = 's1'`);
        for (const table of TABLES) {
            expect(Number((await pool.query(`SELECT count(*) FROM "${table}"`)).rows[0].count), table).toBe(0);
        }
        await pool.query(`INSERT INTO "Site" (id, user_id) VALUES ('s1', 'u1');
            INSERT INTO "SiteMember" (site_id,user_id) VALUES ('s1','u1')`);
    });

    it('allows only one car to consume a detected charge and removes only its later drift', async () => {
        const ended = new Date('2026-12-06T10:00:00Z');
        const recordedAt = new Date('2026-12-06T11:00:00Z');
        for (const job of ['ioniq', 'm3']) {
            await soc.record('s1', job, { socPct: 30, source: 'estimated_drift', confidence: 'estimated', recordedAt: ended });
        }
        const resolveProposal = vi.fn(async () => ({ socPct: 85, chargeEndedAt: ended }));
        const results = await Promise.all(['ioniq', 'm3'].map(job => soc.confirmDetectedChargeAtomically('s1', job, {
            requestedChargeEndedAt: ended, recordedAt, resolveProposal,
        })));
        expect(results.filter(result => result.claimed)).toHaveLength(1);
        expect(resolveProposal).toHaveBeenCalledOnce();
        const rows = await pool.query('SELECT source FROM "VehicleSocSnapshot" ORDER BY source');
        expect(rows.rows.map(row => row.source)).toEqual(['detected_charge', 'estimated_drift']);
        expect(await soc.getDismissedChargeEndedAt('s1')).toEqual(ended);
    });

    it('rolls back a manual anchor when clearing drift fails', async () => {
        const at = new Date('2026-12-06T10:00:00Z');
        await soc.record('s1', 'ioniq', { socPct: 30, source: 'estimated_drift', confidence: 'estimated', recordedAt: at });
        await pool.query(`CREATE FUNCTION reject_drift_cleanup() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'cleanup failed'; END $$;
            CREATE TRIGGER reject_cleanup BEFORE DELETE ON "VehicleSocSnapshot"
            FOR EACH ROW EXECUTE FUNCTION reject_drift_cleanup()`);
        try {
            await expect(soc.recordManualCharge('s1', 'ioniq', 80, at)).rejects.toThrow('cleanup failed');
            expect(await soc.latest('s1', 'ioniq')).toMatchObject({ socPct: 30 });
        } finally {
            await pool.query('DROP FUNCTION reject_drift_cleanup() CASCADE');
        }
        await soc.recordManualCharge('s1', 'ioniq', 80, at);
        expect((await pool.query('SELECT source FROM "VehicleSocSnapshot"')).rows).toEqual([{ source: 'manual' }]);
    });

    it('returns a dismissal without readings only when detecting charges', async () => {
        const ended = new Date('2026-12-01T00:00:00Z');
        await soc.dismissDetectedCharge('s1', ended);
        expect(await soc.forecastChargeState('s1', true)).toEqual({
            snapshotsByJob: new Map(), confirmedAnchorsByJob: new Map(), dismissedEndedAt: ended,
        });
        expect((await soc.forecastChargeState('s1', false)).dismissedEndedAt).toBeNull();
    });

    it('selects different anchors for current charge, charge detection and completed driving', async () => {
        const recordedAt = new Date('2026-12-01T00:00:00Z');
        await soc.record('s1', 'ioniq', { socPct: 65, source: 'manual', confidence: 'anchored', recordedAt });
        await soc.record('s1', 'ioniq', { socPct: 76, source: 'detected_charge', confidence: 'estimated', recordedAt });
        await soc.record('s1', 'ioniq', {
            socPct: 0, unclampedSocPct: -3, source: 'estimated_drift', confidence: 'estimated', recordedAt,
        });

        expect(await soc.forecastChargeState('s1', true)).toEqual({
            snapshotsByJob: await soc.latestBySite('s1'),
            confirmedAnchorsByJob: await soc.latestConfirmedAnchorsBySite('s1'),
            dismissedEndedAt: null,
        });
        expect((await soc.latestBySite('s1')).get('ioniq')).toMatchObject({ socPct: 0, unclampedSocPct: -3 });
        expect((await soc.latestConfirmedAnchorsBySite('s1')).get('ioniq')?.socPct).toBe(76);
        expect((await readVehicleSnapshots(pool, 's1', 'direct')).get('ioniq')?.socPct).toBe(65);
    });

    it('records charge snapshots for car jobs only and returns the latest', async () => {
        expect(await soc.record('s1', 'dishes', { socPct: 50, source: 'manual', confidence: 'anchored', recordedAt: new Date() })).toBeNull();
        expect(await soc.record('s2', 'ioniq', { socPct: 50, source: 'manual', confidence: 'anchored', recordedAt: new Date() })).toBeNull();
        await expect(soc.record('s1', 'ioniq', { socPct: 101, source: 'manual', confidence: 'anchored', recordedAt: new Date() }))
            .rejects.toThrow('between 0% and 100%');

        await soc.record('s1', 'ioniq', { socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: new Date('2026-12-01T00:00:00Z') });
        await soc.record('s1', 'ioniq', { socPct: 62, source: 'wican_webhook', confidence: 'measured', recordedAt: new Date('2026-12-06T00:00:00Z') });
        await soc.record('s1', 'ioniq', { socPct: 70, source: 'estimated_drift', confidence: 'estimated', recordedAt: new Date('2026-12-03T00:00:00Z') });
        expect(await soc.latest('s1', 'ioniq')).toMatchObject({ socPct: 62, source: 'wican_webhook', confidence: 'measured', recordedAt: '2026-12-06T00:00:00.000Z' });

        expect(await soc.prune('s1', new Date('2026-12-10T00:00:00Z'))).toBe(2);
        expect(await soc.latest('s1', 'ioniq')).toMatchObject({ socPct: 62 });
    });

    it('keeps saved driving fields when an older client re-sends only the charge fields', async () => {
        const jobs = new SmartShiftJobsRepo(pool);
        await jobs.update('s1', 'ioniq', {
            carSettings: {
                capacityKwh: 77, initialStateOfCharge: 40, targetStateOfCharge: 80, chargingLevel: 'level2',
                efficiencyMiPerKwh: 3.4, calendarTags: ['#Ioniq5'], isDefaultCalendarCar: true,
            },
        });
        const updated = await jobs.update('s1', 'ioniq', {
            carSettings: { capacityKwh: 77, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2' },
        });
        expect(updated.carSettings).toEqual({
            capacityKwh: 77, initialStateOfCharge: 50, targetStateOfCharge: 80, chargingLevel: 'level2',
            efficiencyMiPerKwh: 3.4, calendarTags: ['ioniq5'], isDefaultCalendarCar: true,
        });
        const quick = await jobs.update('s1', 'ioniq', { quickEditCarCharge: { current: 60 } });
        expect(quick.carSettings).toMatchObject({ initialStateOfCharge: 60, calendarTags: ['ioniq5'] });
        expect((await jobs.list('s1')).map(job => job.id)).toEqual(['ioniq', 'm3', 'dishes']);
    });

    it('backs off a failed home before retrying its expired trips', async () => {
        const { id } = await repo.createSubscription('s1', {
            url: 'https://x.example/retry.ics', label: 'Work', createdByUserId: 'u1',
        });
        await replace('s1', id, [planned('retry')]);
        const now = Date.parse('2026-12-08T18:05:00Z');
        await pool.query(`CREATE FUNCTION fail_prune() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN RAISE EXCEPTION 'fixture'; END $$;
            CREATE TRIGGER fail_prune BEFORE DELETE ON "SiteCalendarTripForecast" FOR EACH ROW EXECUTE FUNCTION fail_prune()`);
        try {
            expect((await runCalendarRetention(pool, () => now)).failed).toBe(1);
        } finally {
            await pool.query('DROP TRIGGER fail_prune ON "SiteCalendarTripForecast"; DROP FUNCTION fail_prune()');
        }
        expect((await runCalendarRetention(pool, () => now + 60_000)).checked).toBe(0);
        expect((await runCalendarRetention(pool, () => now + 15 * 60_000)).deleted).toBe(1);
    });

    it('expires a completed trip without owner sync and rejects a stale replacement', async () => {
        const { id } = await repo.createSubscription('s1', {
            url: 'https://x.example/expiry.ics', label: 'Work', createdByUserId: 'u1',
        });
        const now = new Date('2026-12-08T18:05:00Z');
        const stop = planned('expired');
        stop.returnAt = stop.end.add({ minutes: 45 });
        await replace('s1', id, [stop]);
        const prior = await repo.forecastBasis('s1');
        const result = await runCalendarRetention(pool, () => now.getTime());
        expect(result.failed).toBe(0);
        expect(result.deleted).toBe(1);
        expect((await repo.vehicleUnavailability('s1', now)).get('ioniq')?.getTime()).toBe(stop.returnAt.epochMilliseconds);
        const replay = await repo.replaceSiteTripForecasts('s1', prior, [{ subscriptionId: id, trips: [stop] }]);
        expect(replay === null).toBe(true);
        expect((await runCalendarRetention(pool, () => now.getTime())).checked).toBe(0);
    });

    it('retains only vehicle unavailability until arrival after pruning a completed stop', async () => {
        const { id } = await repo.createSubscription('s1', {
            url: 'https://x.example/return.ics', label: 'Family', createdByUserId: 'u1',
        });
        const end = Temporal.ZonedDateTime.from('2026-12-07T17:00:00Z[UTC]');
        const now = new Date('2026-12-07T17:05:00Z');
        const arrival = new Date('2026-12-07T17:45:00Z');
        await replace('s1', id, [
            planned('stop', { start: end.subtract({ hours: 1 }), end, estimatedWallKwh: null, returnAt: end.add({ minutes: 45 }) }),
            planned('excluded', { start: end.subtract({ hours: 1 }), end, excluded: true, returnAt: end.add({ hours: 2 }) }),
        ]);
        expect((await repo.vehicleUnavailability('s1', now)).get('ioniq')?.getTime()).toBe(arrival.getTime());
        await repo.pruneFinishedTrips('s1', now, []);
        expect((await repo.listTripForecasts('s1')).length).toBe(0);
        expect((await repo.vehicleUnavailability('s1', now)).get('ioniq')?.getTime()).toBe(arrival.getTime());
        expect((await repo.vehicleUnavailability('s1', arrival)).size).toBe(0);
    });

    it('keeps a cached trip in progress across an intervening drift estimate', async () => {
        const { id } = await repo.createSubscription('s1', {
            url: 'https://x.example/live.ics', label: 'Family', createdByUserId: 'u1',
        });
        const trip = planned('ongoing');
        await replace('s1', id, [trip]);
        const now = new Date(trip.start.add({ minutes: 30 }).epochMilliseconds);
        await soc.record('s1', 'ioniq', {
            socPct: 75, source: 'estimated_drift', confidence: 'estimated', recordedAt: now,
        });
        const stored = await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [
            { subscriptionId: id, trips: [trip] },
        ], { now, cars: [] });
        expect(stored?.get(id)?.length).toBe(1);
    });

    it('uses one read when idle but still applies baseline drift and clears legacy trip IDs', async () => {
        await repo.createSubscription('s1', {
            url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1',
        });
        const start = new Date('2026-12-07T08:00:00Z');
        await soc.record('s1', 'ioniq', { socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: start });
        const cars = [{
            jobId: 'ioniq', capacityKwh: 60, initialStateOfCharge: 90,
            driving: { efficiencyMiPerKwh: 4, chargingEfficiency: 0.9, calendarTags: [],
                isDefaultCalendarCar: true, comfortFloorPct: 20, dailyBaselineMiles: 24 },
        }];
        const acquired = vi.fn();
        pool.on('acquire', acquired);
        try {
            expect(await repo.pruneFinishedTrips('s1', new Date(+start + 60000), cars, 'forecast')).toBe(0);
            expect(acquired).toHaveBeenCalledTimes(1);
        } finally {
            pool.off('acquire', acquired);
        }
        expect((await soc.latest('s1', 'ioniq'))?.recordedAt).toBe(start.toISOString());
        const tomorrow = new Date(+start + 86400000);
        expect(await repo.pruneFinishedTrips('s1', tomorrow, cars, 'forecast')).toBe(0);
        expect((await soc.latest('s1', 'ioniq'))?.socPct).toBe(70);
        await pool.query(`INSERT INTO "SiteProcessedCalendarTrip" (site_id,event_uid_hash,vehicle_job_id)
            VALUES ('s1','legacy','ioniq')`);
        await repo.pruneFinishedTrips('s1', tomorrow, cars, 'forecast');
        expect((await pool.query('SELECT * FROM "SiteProcessedCalendarTrip"')).rows).toEqual([]);
    });

    it('folds finished trips into VehicleSocSnapshot and prunes them in one transaction', async () => {
        const sub = await repo.createSubscription('s1', {
            url: 'https://x.example/a.ics', label: 'Family', createdByUserId: 'u1',
        });
        const anchorAt = new Date('2026-12-07T08:00:00Z');
        await soc.record('s1', 'ioniq', {
            socPct: 80, source: 'manual', confidence: 'anchored', recordedAt: anchorAt,
        });

        // One finished trip (ended 10:00Z) and one upcoming trip (ends 20:00Z)
        const finishedStart = Temporal.ZonedDateTime.from('2026-12-07T09:00:00Z[UTC]');
        const futureStart = Temporal.ZonedDateTime.from('2026-12-07T19:00:00Z[UTC]');
        const now = new Date('2026-12-07T12:00:00Z');
        const pruneCars = [{
            jobId: 'ioniq',
            capacityKwh: 77,
            initialStateOfCharge: 80,
            driving: {
                efficiencyMiPerKwh: 3.5,
                chargingEfficiency: 0.9,
                calendarTags: [],
                isDefaultCalendarCar: true,
                comfortFloorPct: 20,
                dailyBaselineMiles: 0,
            },
        }];

        // The forecast was present before the event ended.
        await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [{
            subscriptionId: sub.id,
            trips: [planned('finished-1', {
                localDate: '2026-12-07', start: finishedStart, end: finishedStart.add({ hours: 1 }),
                estimatedWallKwh: 10,
            })],
        }]);
        await repo.replaceSiteTripForecasts(
            's1',
            await repo.forecastBasis('s1'),
            [{
                subscriptionId: sub.id,
                trips: [
                    planned('finished-1', {
                        localDate: '2026-12-07',
                        start: finishedStart,
                        end: finishedStart.add({ hours: 1 }),
                        estimatedWallKwh: 10, // 9 kWh battery = 11.69% of 77 kWh -> ~68.31%
                    }),
                    planned('future-1', {
                        localDate: '2026-12-07',
                        start: futureStart,
                        end: futureStart.add({ hours: 1 }),
                        estimatedWallKwh: 5,
                    }),
                ],
            }],
            { now, cars: pruneCars },
        );

        // Finished row was consumed in SiteCalendarTripForecast; only future row remains.
        const remaining = await repo.listTripForecasts('s1');
        expect(remaining.map(t => t.eventUidHash)).toEqual(['future-1']);

        // Latest SoC reflects the deducted drive!
        const latest = await soc.latest('s1', 'ioniq');
        expect(latest?.source).toBe('estimated_drift');
        expect(latest?.confidence).toBe('estimated');
        expect(latest?.socPct).toBeCloseTo(68.31, 1);

        // Extending the consumed appointment must not re-admit it to the forecast.
        const revised = await repo.replaceSiteTripForecasts('s1', await repo.forecastBasis('s1'), [{
            subscriptionId: sub.id,
            trips: [
                planned('finished-1', {
                    localDate: '2026-12-07', start: finishedStart, end: finishedStart.add({ hours: 5 }),
                    estimatedWallKwh: 10,
                }),
                planned('future-1', {
                    localDate: '2026-12-07', start: futureStart, end: futureStart.add({ hours: 1 }),
                    estimatedWallKwh: 5,
                }),
            ],
        }], { now, cars: pruneCars });
        expect(revised?.get(sub.id)?.length).toBe(1);
        expect(await repo.pruneFinishedTrips('s1', new Date('2026-12-07T15:00:00Z'), pruneCars)).toBe(0);
        expect((await soc.latest('s1', 'ioniq'))?.socPct).toBeCloseTo(68.31, 1);

        // When time advances past future-1 and a 304 Not Modified prune runs, it folds & deletes future-1 too.
        const later = new Date('2026-12-07T22:00:00Z');
        const prunedCount = await repo.pruneFinishedTrips('s1', later, pruneCars, 'forecast');
        expect(prunedCount).toBe(1);
        expect(await repo.listTripForecasts('s1')).toEqual([]);
        const afterSecond = await soc.latest('s1', 'ioniq');
        expect(afterSecond?.socPct).toBeCloseTo(62.47, 1);
    });

    it('records and retrieves detected charge dismissals per site', async () => {
        expect(await soc.getDismissedChargeEndedAt('s1')).toBeNull();
        const t1 = new Date('2026-12-07T10:00:00Z');
        await soc.dismissDetectedCharge('s1', t1);
        expect((await soc.getDismissedChargeEndedAt('s1'))?.toISOString()).toBe(t1.toISOString());
        const t0 = new Date('2026-12-07T08:00:00Z');
        await soc.dismissDetectedCharge('s1', t0);
        // GREATEST keeps the newer dismissal
        expect((await soc.getDismissedChargeEndedAt('s1'))?.toISOString()).toBe(t1.toISOString());
    });
});
