import { describe, expect, it, vi } from 'vitest';
import { createActivityTestDatabase, safeActivityTestSocket } from '@/features/battery-saver/server/battery-hold-activity-test-db';
import { sharedHome } from './shared-home';

const query = vi.hoisted(() => vi.fn());
vi.mock('./db', () => ({ pool: { query } }));

describe.skipIf(!safeActivityTestSocket)('shared home visibility', () => {
    it('hides integrations and trips after deactivation or departure even with legacy rows', async () => {
        const db = await createActivityTestDatabase('shared_home_visibility');
        try {
            query.mockImplementation((sql, args) => db.query(sql, args));
            await db.query(`
                ALTER TABLE "User" ADD COLUMN display_name text, ADD COLUMN email text,
                    ADD COLUMN tesla_email text, ADD COLUMN session_version int DEFAULT 1;
                INSERT INTO "User" (id) VALUES ('owner'), ('viewer');
                CREATE TABLE "SiteMember" AS SELECT 'home' AS site_id, 'owner' AS user_id, now() AS joined_at, NULL::timestamptz AS access_suspended_at;
                INSERT INTO "SiteMember" VALUES ('home', 'viewer', now(), NULL);
                CREATE TABLE "SiteCalendarSubscription" AS SELECT 'home' AS site_id, 'owner' AS created_by_user_id, 1 AS id;
                CREATE TABLE "TrmnlInstallation" AS SELECT 'home' AS site_id, 'owner' AS installed_by_user_id, 'device' AS uuid;
                CREATE TABLE "OAuthGrantSite" AS SELECT 'home' AS site_id, 1 AS grant_id;
                CREATE TABLE "OAuthGrant" AS SELECT 1 AS id, 'owner' AS user_id, 1 AS session_version,
                    'oauth' AS kind, 'Example' AS client_name, NULL::timestamptz AS revoked_at, now() + interval '1 day' AS max_expires_at;
                CREATE TABLE "SiteLoadProfile" AS SELECT 'home' AS site_id, 1 AS id, 'Car' AS name, '{}'::jsonb AS car_settings;
                CREATE TABLE "SiteCalendarTripForecast" AS SELECT 'home' AS site_id, 1 AS vehicle_job_id, 1 AS subscription_id,
                    now() + interval '1 hour' AS depart_at, now() + interval '2 hours' AS end_at,
                    'Private appointment' AS title, 'Private address' AS location,
                    4 AS estimated_wall_kwh, 10 AS distance_miles, false AS excluded, NULL::text AS skip_reason;
            `);
            const [trip] = (await sharedHome('home', 'viewer')).trips;
            expect(Object.keys(trip).sort().join(',')).toBe('departure,energy,vehicle');
            expect(trip.vehicle === 'Car' && trip.energy === 4 && Number.isFinite(Date.parse(trip.departure))).toBe(true);
            await db.query('UPDATE "SiteCalendarTripForecast" SET estimated_wall_kwh = NULL, distance_miles = 33');
            const [estimated] = (await sharedHome('home', 'viewer')).trips;
            expect(Object.keys(estimated).sort().join(',')).toBe('departure,energy,vehicle');
            expect(estimated.energy).toBeCloseTo(11.11);
            expect((await sharedHome('home', 'owner')).trips.length).toBe(0);
            const counts = async () => {
                const summary = await sharedHome('home', 'viewer');
                return [summary.members.length, summary.integrations.length, summary.trips.length];
            };
            expect(await counts()).toEqual([1, 3, 1]);
            await db.query('UPDATE "SiteMember" SET access_suspended_at=now()');
            expect(await counts()).toEqual([0, 0, 0]);
            await db.query('UPDATE "SiteMember" SET access_suspended_at=NULL');
            expect(await counts()).toEqual([1, 3, 1]);
            await db.query('UPDATE "User" SET is_active = false');
            expect(await counts()).toEqual([0, 0, 0]);
            await db.query('UPDATE "User" SET is_active = true; DELETE FROM "SiteMember"');
            expect(await counts()).toEqual([0, 0, 0]);
        } finally {
            await db.end();
        }
    });
});
