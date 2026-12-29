import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

const local = vi.hoisted(() => ({ database: undefined as unknown as Pool }));
vi.mock('./db', () => ({ pool: {
  query: (...args: unknown[]) => Reflect.apply(local.database.query, local.database, args),
  connect: () => local.database.connect(),
} }));
const daily = vi.hoisted(() => ({ client: vi.fn(), sync: vi.fn() }));
vi.mock('./tesla-client-factory', async (importOriginal) => ({
  ...await importOriginal<typeof import('./tesla-client-factory')>(), createTeslaClientForUser: daily.client,
}));
vi.mock('./site-membership-service', () => ({
  SiteMembershipService: class { syncLogin = daily.sync; },
}));
import { changeControl, readControls, isPaused } from './emergency-controls';
import { restoreBattery } from './battery-hold-service';
import { BatteryHoldRepo } from './battery-hold-repo';
import { BatteryHoldActivityRepo } from './battery-hold-activity-repo';
import { SiteRepo } from './site-repo';
import { reconcileDueMemberships } from './site-membership-daily';
import { createTeslaClientForSite } from './tesla-client-factory';
import * as observability from './observability';
import { UserRepo } from './user-repo';
import { RETIRED_ACCOUNTS_SQL } from './email/reconnect-audiences';
import { SiteMembershipJoinRepo } from './site-membership-join-repo';
import { accountForConfirmedEmail } from './accounts/account-for-email';
import { getConnectAccountSummary } from './accounts/account-fold';
import { decideProviderConnect } from './accounts/provider-connect';
import { TeslaAuthService } from './tesla-auth-service';
import { requiresTeslaReconnect } from './tesla-refresh-outcome';
import { mergeEmptyDuplicateSite } from './site-merge';
import type { EnergySiteInfo, FleetProduct, TeslaClient } from './tesla-client';

const socket = process.env.SITE_MEMBERSHIP_TEST_SOCKET;
const safeSocket = socket && /^\/(?:private\/)?tmp\/site-membership-pg-[a-zA-Z0-9]+$/.test(socket);
if (socket && !safeSocket) throw new Error('Site membership tests require a disposable local socket');

const migration = 'db-migrations/20261109135834_add_site_member.sql';

describe.skipIf(!safeSocket)('Site membership PostgreSQL schema and claims', () => {
  const repo = new BatteryHoldRepo();
  let backfill: { tesla_hardware_id: string; tesla_connection_user_id: string; tesla_energy_site_id: string };

  // Compare both directions, including null timestamps and any unexpected extra rows.
  async function expectConnectionParity() {
    const { rows } = await local.database.query(`
      SELECT count(*)::int AS differences
      FROM "SiteMember" m FULL JOIN "SystemConnection" c
        ON (c.energy_system_id, c.account_id) = (m.site_id, m.user_id)
      WHERE (c.provider, c.resource_id, c.last_seen_at, c.commands_denied_at, c.access_suspended_at)
        IS DISTINCT FROM ('tesla', m.tesla_energy_site_id, m.last_seen_in_tesla_at,
                          m.commands_denied_at, m.access_suspended_at)
         OR m.site_id IS NULL OR c.energy_system_id IS NULL`);
    expect(rows).toEqual([{ differences: 0 }]);
  }

  beforeAll(async () => {
    local.database = new Pool({ host: socket, port: 55453, user: process.env.USER, database: 'postgres', max: 5 });
    for (const role of ['anon', 'authenticated', 'service_role']) {
      await local.database.query(`CREATE ROLE ${role}`);
    }
    await local.database.query(await readFile('db-migrations/20261218144822_battery_saver_start_control.sql', 'utf8'));
    await local.database.query(`CREATE TABLE "User" (
      id text PRIMARY KEY, display_name text, email text, email_verified_at timestamptz,
      session_version integer NOT NULL DEFAULT 0, tesla_email text, is_active boolean DEFAULT true,
      access_token text, refresh_token text,
      tesla_credential_generation integer DEFAULT 0, tesla_disconnected_at timestamptz,
      auth_status text, tesla_refresh_state text DEFAULT 'ready', fleet_api_base_url text,
      refresh_lock_expires bigint, tesla_refresh_retry_after bigint,
      auth_lost_at timestamptz, auth_restored_at timestamptz,
      token_expires_at bigint, refresh_token_fp text, tesla_refresh_attempt_id text, is_refreshing integer DEFAULT 0,
      tesla_subject text, connection_client text NOT NULL DEFAULT 'tesla:pwusage',
      roles text[] NOT NULL DEFAULT '{}'::text[]
    )`);
    await local.database.query(`CREATE TABLE "Site" (
      id text PRIMARY KEY, user_id text REFERENCES "User"(id), json jsonb,
      last_live_refresh_at bigint, name text NOT NULL DEFAULT 'Home',
      history_backfill_from timestamptz, utility text, updated timestamptz, installed timestamptz NOT NULL DEFAULT now(), timezone text NOT NULL DEFAULT 'UTC'
    )`);
    await local.database.query(`CREATE TABLE "TrmnlInstallation" (
      id bigserial PRIMARY KEY, site_id text REFERENCES "Site"(id)
    )`);
    // Minimal stand-ins: the merge only counts rows, and a bare delete of a site with summaries must fail.
    await local.database.query(`CREATE TABLE "EnergyDayArchive" (id bigserial PRIMARY KEY,
      site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
      day_end timestamptz, first_timestamp timestamptz, payload bytea,
      day_start timestamptz NOT NULL DEFAULT now(), sample_count integer NOT NULL DEFAULT 1, status text)`);
    // Real summaries cascade from their archive row, and a bare delete of a site that has them must fail.
    await local.database.query(`CREATE TABLE "EnergyDaySummary" (id bigserial PRIMARY KEY,
      site_id text NOT NULL REFERENCES "Site"(id),
      archive_id bigint REFERENCES "EnergyDayArchive"(id) ON DELETE CASCADE)`);
    for (const file of [
      '20260525000000_add_battery_hold.sql',
      '20260525010000_battery_hold_enhancements.sql',
      '20260525020000_add_cancelled_observed_reserve.sql',
      '20261002135116_battery_hold_monitoring.sql',
      '20261014133344_battery_hold_monitor_claim.sql',
      '20261015110716_battery_hold_activities.sql',
      '20261015124139_battery_hold_activity_ended_token.sql',
      '20261218181607_battery_reserve_verification.sql',
    ]) await local.database.query(await readFile(`db-migrations/${file}`, 'utf8'));
    await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u1', 'r1')`);
    await local.database.query(`INSERT INTO "Site" (id, user_id, json) VALUES ('s1', 'u1', '{"id":"hardware-1"}')`);
    const sql = await readFile(migration, 'utf8');
    await local.database.query(sql);
    await local.database.query(sql);
    await local.database.query(await readFile('db-migrations/20261109150459_add_memberships_attempted_at.sql', 'utf8'));
    // Minimal stand-in so the account-deletion cascades migration can re-point its author FK.
    await local.database.query(`CREATE TABLE "SystemAnnouncement" (id bigserial PRIMARY KEY, author_id text REFERENCES "User"(id))`);
    await local.database.query(await readFile('db-migrations/20261110084828_user_account_deletion_cascades.sql', 'utf8'));
    const orphanedAt = await readFile('db-migrations/20261110104600_add_site_orphaned_at.sql', 'utf8');
    await local.database.query(orphanedAt);
    await local.database.query(orphanedAt);
    const provenance = await readFile('db-migrations/20261216115012_site_creator_provenance.sql', 'utf8');
    await local.database.query(provenance);
    await local.database.query(provenance);
    expect((await local.database.query(`SELECT created_by_user_id FROM "Site" WHERE id='s1'`)).rows[0])
      .toEqual({ created_by_user_id: null });
    await local.database.query(`CREATE TABLE "ArchiveObjectTombstone" (bucket text, object_key text)`);
    // Minimal stand-ins: connecting Tesla only asks whether the account has any.
    await local.database.query(`CREATE TABLE "OAuthGrant" (user_id text);
      CREATE TABLE "SiteCalendarSubscription" (created_by_user_id text)`);
    for (const file of [
      '20261220183006_archive_erasure_evidence.sql', '20261220200006_pause_reconnection_during_archive_erasure.sql',
      '20261220201229_pause_archive_hardware_reconnection.sql', '20261220201755_guard_archive_aliases_and_orphan_purge.sql',
      '20261220202550_guard_learned_archive_aliases.sql',
      '20261220224234_protect_battery_start_identity.sql',
    ]) await local.database.query(await readFile(`db-migrations/${file}`, 'utf8'));
    const mirror = await readFile('db-migrations/20261225224517_mirror_system_connections.sql', 'utf8');
    await local.database.query(mirror);
    await expectConnectionParity();
    await local.database.query(mirror);
    await expectConnectionParity();
    const parents = await readFile('db-migrations/20261226101704_provisional_home_utility_service.sql', 'utf8');
    await local.database.query(parents);
    const first = await parentLinks();
    expect(first).toEqual([{ id: 's1', service: expect.any(String), home: expect.any(String) }]);
    await local.database.query(parents);
    expect(await parentLinks()).toEqual(first);
    const membership = await readFile('db-migrations/20261226104451_home_membership.sql', 'utf8');
    await local.database.query(`INSERT INTO "User" (id,roles) VALUES ('operator','{admin}');
      INSERT INTO "Site" (id,user_id,created_by_user_id) VALUES ('known','operator','u1'),('departed','operator','u1');
      INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id)
      VALUES ('known','u1','creator'),('known','operator','alternate'),('departed','operator','sole')`);
    await local.database.query(membership);
    await local.database.query(membership);
    await local.database.query(await readFile('db-migrations/20261226235509_legacy_onboarding_cutoff.sql', 'utf8'));
    await local.database.query(await readFile('db-migrations/20261227092156_legacy_fresh_setup.sql', 'utf8'));
    for (const file of [
      '20261227093439_fresh_history_boundary.sql',
      '20261227173314_home_admin_recovery.sql',
      '20261227195306_home_admin_request.sql',
      '20261227210726_single_home_admin_claim.sql',
      '20261227220634_self_service_home_admin.sql',
      '20261228094712_scope_home_admin_web_queries.sql',
      '20261228101700_harden_home_admin_claim_locks.sql',
    ]) await local.database.query(await readFile(`db-migrations/${file}`, 'utf8'));
    expect((await local.database.query(`SELECT site_id,account_id,role,basis FROM home_membership_comparison
      WHERE site_id IN ('known','departed') ORDER BY site_id,account_id`)).rows).toEqual([
      { site_id: 'departed', account_id: 'operator', role: 'member', basis: 'tesla' },
      { site_id: 'known', account_id: 'operator', role: 'member', basis: 'tesla' },
      { site_id: 'known', account_id: 'u1', role: 'admin', basis: 'explicit' },
    ]);
    await local.database.query(`DELETE FROM "Site" WHERE id IN ('known','departed')`);
    expect((await local.database.query('SELECT role, basis FROM "HomeMembership"')).rows)
      .toEqual([{ role: 'member', basis: 'tesla' }]);
    backfill = (await local.database.query(`SELECT s.tesla_hardware_id, s.tesla_connection_user_id,
      m.tesla_energy_site_id FROM "Site" s JOIN "SiteMember" m ON m.site_id=s.id WHERE s.id='s1'`)).rows[0];
  });
  afterEach(async () => {
    await expectConnectionParity();
    for (const link of await parentLinks()) {
      expect(link).toEqual({ id: expect.any(String), service: expect.any(String), home: expect.any(String) });
    }
  });
  afterAll(async () => { await local.database?.end(); });
  beforeEach(async () => {
    await local.database.query(`TRUNCATE "LegacyCutoff", "BatteryHoldStartClaim", "BatteryHoldActivity", "BatteryHold", "TrmnlInstallation", "SiteMember", "Site", "UtilityService", "Home", "User" CASCADE`);
    await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u1', 'r1'), ('u2', 'r2')`);
    await local.database.query(`INSERT INTO "Site" (id, user_id, json, tesla_hardware_id) VALUES
      ('s1', 'u1', '{"id":"hardware-1"}', 'hardware-1'),
      ('s2', 'u2', '{"id":"hardware-1"}', 'hardware-1')`);
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u1', 's1'), ('s2', 'u2', 's2')`);
    await local.database.query(`UPDATE "Site" SET tesla_connection_user_id=user_id`);
  });

  it('backfills hardware and the original Tesla ID and reruns safely', () => {
    expect(backfill).toEqual({ tesla_hardware_id: 'hardware-1', tesla_connection_user_id: 'u1', tesla_energy_site_id: 's1' });
  });

  async function parentLinks() {
    return (await local.database.query(`SELECT s.id, u.id AS service, h.id AS home
      FROM "Site" s FULL JOIN "UtilityService" u ON u.id=s.utility_service_id
      FULL JOIN "Home" h ON h.id=u.home_id ORDER BY s.id`)).rows;
  }

  it('preserves the explicit creator across provider loss without granting command access', async () => {
    await new SiteRepo().upsertSite({ id: 'third', createdByUserId: 'u1' });
    await local.database.query(`INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id)
      VALUES ('third','u1','1001'), ('third','u2','2002');
      UPDATE "Site" SET tesla_connection_user_id='u2' WHERE id='third';
      UPDATE "User" SET refresh_token=NULL WHERE id='u1'`);
    expect((await local.database.query(`SELECT account_id, role, basis, candidate_access
      FROM home_membership_comparison WHERE site_id='third' ORDER BY account_id`)).rows).toEqual([
      { account_id: 'u1', role: 'admin', basis: 'explicit', candidate_access: true },
      { account_id: 'u2', role: 'member', basis: 'tesla', candidate_access: true },
    ]);
    await local.database.query(`DELETE FROM "SiteMember" WHERE site_id='third' AND user_id='u1'`);
    expect(await new UserRepo().getTokensForSiteMember('third', 'u1', true)).toBeNull();
    expect(await new UserRepo().getTokensForSiteMember('third', 'u2', true)).toBeTruthy();
    expect((await local.database.query(`SELECT legacy_access, candidate_access FROM home_membership_comparison
      WHERE site_id='third' AND account_id='u1'`)).rows).toEqual([{ legacy_access: false, candidate_access: true }]);
  });

  it('keeps only explicit Home access after a disconnect and drops it on removal', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    try {
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'home');
      await sites.upsertSite({ id: 'saved', createdByUserId: 'u1' });
      await db.query(`INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('saved','u1','1001');
        INSERT INTO "EnergyDayArchive" (site_id,sample_count,status) VALUES ('saved',12,'complete');
        UPDATE "User" SET refresh_token=NULL, auth_status='revoked', tesla_refresh_state='reconnect_required'
        WHERE id='u1'`);
      // The same account also has conditional access to s1. Its old mapping cannot authorize a read.
      expect((await sites.getSiteSummariesForUser('u1')).map(s => s.id)).toEqual(['saved']);
      await db.query(`DELETE FROM "SiteMember" WHERE site_id='saved'`);
      expect(await sites.getSiteSummariesForUser('u1')).toMatchObject([{ id: 'saved', readOnly: true }]);
      expect(await new UserRepo().getTokensForSiteMember('saved', 'u1', true)).toBeNull();
      await db.query(`INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
        SELECT home_id,account_id FROM "HomeMembership" WHERE account_id='u1' AND basis='explicit'`);
      expect(await sites.getSiteSummariesForUser('u1')).toEqual([]);
      expect((await db.query(`SELECT sample_count FROM "EnergyDayArchive" WHERE site_id='saved'`)).rows)
        .toEqual([{ sample_count: 12 }]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('requires new system evidence after disconnect but tolerates a temporary provider error', async () => {
    const db = local.database;
    const eligible = async () => (await db.query(`SELECT candidate_access FROM home_membership_comparison
      WHERE site_id='s1' AND account_id='u1'`)).rows[0].candidate_access;
    await db.query(`UPDATE "User" SET auth_status='error' WHERE id='u1'`);
    expect(await eligible()).toBe(true);
    await db.query(`UPDATE "User" SET auth_status='revoked', refresh_token=NULL WHERE id='u1'`);
    expect(await eligible()).toBe(false);
    await db.query(`UPDATE "User" SET auth_status='active', refresh_token='new' WHERE id='u1'`);
    expect(await eligible()).toBe(false);
    await db.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at=now() WHERE site_id='s1'`);
    expect(await eligible()).toBe(true);
  });

  it('compares conditional proof, archive suspension and Home removal independently', async () => {
    const db = local.database;
    const access = async () => (await db.query(`SELECT legacy_access, candidate_access
      FROM home_membership_comparison WHERE site_id='s1'`)).rows[0];
    expect(await access()).toEqual({ legacy_access: true, candidate_access: true });
    await db.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '3 days' WHERE site_id='s1'`);
    expect(await access()).toEqual({ legacy_access: true, candidate_access: false });
    await db.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at=now(), access_suspended_at=now() WHERE site_id='s1'`);
    expect(await access()).toEqual({ legacy_access: false, candidate_access: false });
    await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE site_id='s1'`);
    expect(await access()).toEqual({ legacy_access: true, candidate_access: true });
    await db.query(`UPDATE "HomeMembership" SET suspended_at=now() WHERE account_id='u1';
      UPDATE "SiteMember" SET last_seen_in_tesla_at=now() WHERE site_id='s1'`);
    expect(await access()).toEqual({ legacy_access: true, candidate_access: false });
    await db.query(`UPDATE "Site" SET tesla_connection_user_id=NULL WHERE id='s1';
      DELETE FROM "SiteMember" WHERE site_id='s1';
      INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u1','replacement')`);
    expect(await access()).toEqual({ legacy_access: true, candidate_access: false });
    await db.query(`INSERT INTO "HomeMembershipRemoval" (home_id,account_id,removed_by_account_id)
      SELECT home_id,account_id,'u2' FROM "HomeMembership" WHERE account_id='u1';
      UPDATE "Site" SET tesla_connection_user_id=NULL WHERE id='s1';
      DELETE FROM "SiteMember" WHERE site_id='s1';
      INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u1','new-resource')`);
    expect(await access()).toEqual({ legacy_access: true, candidate_access: false });
    expect((await db.query(`SELECT * FROM "HomeMembership" WHERE account_id='u1'`)).rows).toEqual([]);
  });

  it('keeps provisional parents separate across concurrent legacy imports and retries', async () => {
    const sites = new SiteRepo();
    const original = await parentLinks();
    expect(original).toHaveLength(2);
    expect(original[0].home).not.toEqual(original[1].home);
    expect(original[0].service).not.toEqual(original[1].service);
    const refresh = () => sites.upsertSite({ id: 'third', createdByUserId: 'u1' });
    await Promise.all([refresh(), refresh()]);
    const imported = await parentLinks();
    expect(imported).toEqual([...original, { id: 'third', service: expect.any(String), home: expect.any(String) }]);
    await refresh();
    expect(await parentLinks()).toEqual(imported);
    await local.database.query(`DELETE FROM "Site" WHERE id='third'`);
    expect(await parentLinks()).toEqual(original);
  });

  it('rejects reparenting while grouping is disabled', async () => {
    const before = await parentLinks();
    await expect(local.database.query(`UPDATE "Site" SET utility_service_id=gen_random_uuid() WHERE id='s1'`))
      .rejects.toThrow('Reassigning a provisional Utility Service is disabled');
    expect(await parentLinks()).toEqual(before);
  });

  it.each(['SystemConnection', 'Home', 'UtilityService'])('restricts %s to server access', async table => {
    const { rows } = await local.database.query(`
      SELECT relrowsecurity AS rls,
        has_table_privilege('anon', oid, 'SELECT,INSERT,UPDATE,DELETE') AS anonymous,
        has_table_privilege('authenticated', oid, 'SELECT,INSERT,UPDATE,DELETE') AS signed_in,
        has_table_privilege('service_role', oid, 'SELECT') AS server
      FROM pg_class WHERE relnamespace='public'::regnamespace AND relname=$1`, [table]);
    expect(rows).toEqual([{ rls: true, anonymous: false, signed_in: false, server: true }]);
  });

  it('requires a mirror for the selected system even when another system uses the same account', async () => {
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s2', 'u1', 'other')`);
    await expect(local.database.query(`DELETE FROM "SystemConnection" WHERE energy_system_id='s1'`))
      .rejects.toMatchObject({ code: '23503', constraint: 'site_selected_system_connection' });
  });

  it('mirrors command denial and suspension, rolls back both writes and cascades account removal', async () => {
    const client = await local.database.connect();
    try {
      await client.query('BEGIN');
      await client.query(`UPDATE "SiteMember" SET commands_denied_at=now(), access_suspended_at=now()
        WHERE site_id='s1'`);
      expect((await client.query(`SELECT commands_denied_at IS NOT NULL AND access_suspended_at IS NOT NULL AS held
        FROM "SystemConnection" WHERE energy_system_id='s1'`)).rows).toEqual([{ held: true }]);
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }
    expect((await local.database.query(`SELECT commands_denied_at, access_suspended_at
      FROM "SystemConnection" WHERE energy_system_id='s1'`)).rows)
      .toEqual([{ commands_denied_at: null, access_suspended_at: null }]);
    await local.database.query(`DELETE FROM "User" WHERE id='u1'`);
    expect((await local.database.query(`SELECT account_id FROM "SystemConnection"`)).rows)
      .toEqual([{ account_id: 'u2' }]);
  });

  it('requires the connection to be a member and clears it on removal', async () => {
    await expect(local.database.query(`UPDATE "Site" SET tesla_connection_user_id='u2' WHERE id='s1'`)).rejects.toThrow();
    await local.database.query(`DELETE FROM "SiteMember" WHERE site_id='s1' AND user_id='u1'`);
    const row = (await local.database.query(`SELECT tesla_connection_user_id FROM "Site" WHERE id='s1'`)).rows[0];
    expect(row.tesla_connection_user_id).toBeNull();
  });

  it('mirrors assignment and removes only IDs absent from a newer successful product list', async () => {
    const sites = new SiteRepo();
    const oldListFetchedAt = new Date(Date.now() - 60_000);
    await sites.assignSiteToUser('s1', 'u1');
    expect(await sites.removeSitesMissingFromTesla('u1', [], oldListFetchedAt)).toEqual([]);
    expect(await sites.removeSitesMissingFromTesla('u1', ['s1'], new Date(Date.now() + 1000))).toEqual([]);
    expect(await sites.removeSitesMissingFromTesla('u1', [], new Date(Date.now() + 2000))).toEqual(['s1']);
    const row = (await local.database.query(`SELECT user_id, tesla_connection_user_id FROM "Site" WHERE id='s1'`)).rows[0];
    expect(row).toEqual({ user_id: null, tesla_connection_user_id: null });
    // Removing the sole member in the same statement must start the orphan clock.
    expect((await local.database.query(`SELECT orphaned_at FROM "Site" WHERE id='s1'`)).rows[0].orphaned_at).toBeInstanceOf(Date);
    expect((await local.database.query(`SELECT orphaned_at FROM "Site" WHERE id='s2'`)).rows[0].orphaned_at).toBeNull();
  });

  it('loads the connection grant and the pinned member’s current Tesla ID together', async () => {
    const users = new UserRepo();
    const sites = new SiteRepo();
    const first = await users.getTokensForSite('s1');
    expect(first?.user_id).toBe('u1');
    expect(first?.tesla_energy_site_id).toBe('s1');
    await local.database.query(`UPDATE "SiteMember" SET tesla_energy_site_id='reinvite-1' WHERE site_id='s1'`);
    expect((await users.getTokensForSiteMember('s1', 'u1'))?.tesla_energy_site_id).toBe('reinvite-1');
    expect((await users.getTokensForSite('s1'))?.tesla_energy_site_id).toBe('reinvite-1');
    expect(await sites.getSiteIdsForTeslaIds(['reinvite-1'])).toEqual(['s1']);
    expect(await sites.getSiteIdsForTeslaIds(['s1'])).toEqual([]);
  });

  it.each(['shadow', 'system'])('compares selected and pinned mappings without trusting drift in %s mode', async mode => {
    const users = new UserRepo();
    const db = local.database;
    const events = vi.spyOn(observability, 'logEvent').mockImplementation(() => {});
    vi.stubEnv('SYSTEM_CONNECTION_READS', mode);
    try {
      await db.query(`INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u2','alternate')`);
      const selected = await users.getTokensForSite('s1');
      expect(selected).toMatchObject({ user_id: 'u1', tesla_energy_site_id: 's1', refresh_token: 'r1' });
      if (mode === 'shadow') {
        expect(events).toHaveBeenCalledWith('info', 'site.connection.compared', { mode, lookup: 'selected' });
      } else {
        expect(events).not.toHaveBeenCalled();
      }
      events.mockClear();
      await db.query(`UPDATE "SystemConnection" SET resource_id='wrong' WHERE energy_system_id='s1' AND account_id='u1';
        DELETE FROM "SystemConnection" WHERE energy_system_id='s1' AND account_id='u2'`);
      expect(await users.getTokensForSite('s1')).toEqual(selected);
      expect(await users.getTokensForSiteMember('s1', 'u1', true)).toMatchObject({ tesla_energy_site_id: 's1' });
      expect(await users.getTokensForSiteMember('s1', 'u2')).toMatchObject({ tesla_energy_site_id: 'alternate', refresh_token: 'r2' });
      expect(await users.getTokensForSiteMember('s1', 'unknown')).toBeNull();
      expect(events.mock.calls).toEqual(['selected', 'command', 'pinned'].map(lookup =>
        ['warn', 'site.connection.mismatch', { mode, lookup }]));
      await db.query(`UPDATE "SystemConnection" SET resource_id='s1', access_suspended_at=now()
        WHERE energy_system_id='s1' AND account_id='u1'`);
      expect(await users.getTokensForSite('s1')).toEqual(selected);
      expect(events).toHaveBeenCalledTimes(4);
      vi.stubEnv('SYSTEM_CONNECTION_READS', 'legacy');
      expect(await users.getTokensForSite('s1')).toEqual(selected);
      expect(events).toHaveBeenCalledTimes(4);
    } finally {
      events.mockRestore();
      vi.unstubAllEnvs();
      await db.query(`DELETE FROM "SiteMember" WHERE site_id='s1' AND user_id='u2';
        UPDATE "SiteMember" SET access_suspended_at=NULL WHERE site_id='s1'`);
    }
  });

  it('uses the pinned grant and current resource for live and history after selection moves', async () => {
    const db = local.database;
    const send = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      Response.json({ response: { time_series: [] } }));
    vi.stubEnv('SYSTEM_CONNECTION_READS', 'system');
    try {
      await db.query(`UPDATE "User" SET access_token=id;
        INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u2','second');
        UPDATE "SiteMember" SET tesla_energy_site_id='first' WHERE user_id='u1'`);
      const client = await createTeslaClientForSite('s1');
      expect(client).not.toBeNull();
      await client!.getLiveStatus('s1');
      await db.query(`UPDATE "Site" SET tesla_connection_user_id='u2' WHERE id='s1';
        UPDATE "SiteMember" SET tesla_energy_site_id='remapped' WHERE user_id='u1'`);
      await client!.getEnergyHistory('s1', new Date(0), new Date(86400000), 'day', 'UTC');
      const next = await createTeslaClientForSite('s1');
      await next!.getLiveStatus('s1');
      expect(send.mock.calls.map(([url, options]) =>
        [new URL(String(url)).pathname, new Headers(options?.headers).get('Authorization')])).toEqual([
        ['/api/1/energy_sites/first/live_status', 'Bearer u1'],
        ['/api/1/energy_sites/remapped/calendar_history', 'Bearer u1'],
        ['/api/1/energy_sites/second/live_status', 'Bearer u2'],
      ]);
    } finally {
      send.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('falls back to a legacy read when the mirror migration is absent', async () => {
    const db = local.database;
    const events = vi.spyOn(observability, 'logEvent').mockImplementation(() => {});
    vi.stubEnv('SYSTEM_CONNECTION_READS', 'system');
    await db.query('ALTER TABLE "SystemConnection" RENAME TO unavailable');
    try {
      expect(await new UserRepo().getTokensForSiteMember('s1', 'u1')).toMatchObject({ tesla_energy_site_id: 's1' });
      expect(events.mock.calls).toEqual([['warn', 'site.connection.unavailable', { mode: 'system', lookup: 'pinned' }]]);
    } finally {
      await db.query('ALTER TABLE unavailable RENAME TO "SystemConnection"');
      events.mockRestore();
      vi.unstubAllEnvs();
    }
  });

  it('blocks new commands but preserves restoration for suspended and paused homes', async () => {
    const users = new UserRepo();
    const db = local.database;
    const eligible = async (command: boolean) => Boolean(await users.getTokensForSiteMember('s1', 'u1', command));
    try {
      expect(await eligible(true)).toBe(true);
      await db.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE site_id='s1'`);
      expect(await eligible(true)).toBe(false);
      expect(await eligible(false)).toBe(true);
      await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE site_id='s1';
        INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('s1','','[]')`);
      expect(await eligible(true)).toBe(false);
      expect(await eligible(false)).toBe(true);
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('authorizes every shared-site member, but not an unrelated account', async () => {
    const activities = new BatteryHoldActivityRepo();
    await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u3', 'r3')`);
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u2', 'invited-id')`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      await expect(activities.userCanAccessSite('u2', 's1')).resolves.toBe(true);
      await expect(activities.userCanAccessSite('u3', 's1')).resolves.toBe(false);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(['home', 'compat'])('rechecks %s access before Live Activity registration and delivery', async mode => {
    const db = local.database;
    const activities = new BatteryHoldActivityRepo();
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
    await db.query(`INSERT INTO "BatteryHoldActivity"
      (hold_id,user_id,registration_id,push_token,apns_environment,expires_at,desired_version,desired_snapshot)
      VALUES ($1,'u1',$2,'push-token','sandbox',now()+interval '1 hour',1,'{"status":"active"}')`, [hold.id, randomUUID()]);
    const check = async (allowed: boolean) => {
      const access = await activities.userCanAccessSite('u1', 's1');
      const claims = await activities.claimForDelivery({ owner: randomUUID(), environments: ['sandbox'], limit: 1 });
      expect([access, claims.length]).toEqual([allowed, allowed ? 1 : 0]);
      await db.query('UPDATE "BatteryHoldActivity" SET claim_owner=NULL, claim_expires_at=NULL');
    };
    try {
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', mode);
      await check(true);
      await db.query(`UPDATE "HomeMembership" SET suspended_at=now() WHERE account_id='u1'`);
      await check(false);
      await db.query(`UPDATE "HomeMembership" SET suspended_at=NULL, verified_until=now() WHERE account_id='u1'`);
      await check(mode === 'compat');
      await db.query(`UPDATE "HomeMembership" SET verified_until=now()+interval '1 day' WHERE account_id='u1';
        UPDATE "User" SET membership_proof_invalidated_at=now() WHERE id='u1'`);
      await check(mode === 'compat');
      await db.query(`UPDATE "User" SET membership_proof_invalidated_at=NULL WHERE id='u1';
        INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
        SELECT home_id,account_id FROM "HomeMembership" WHERE account_id='u1'`);
      await check(false);
    } finally { vi.unstubAllEnvs(); }
  });

  it('keeps the creator through failover and clears it on account deletion', async ({ onTestFinished }) => {
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const joins = new SiteMembershipJoinRepo();
    const sites = new SiteRepo();
    const hardwareId = 'new-hardware';
    const info = { id: hardwareId } as EnergySiteInfo;
    const creator = async () => (await local.database.query(
      `SELECT created_by_user_id FROM "Site" WHERE id='new-site'`)).rows[0].created_by_user_id;
    await joins.commitDecision({ userId: 'u1', teslaId: 'new-site', info, hardwareId,
      observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() });
    expect(await creator()).toBe('u1');
    await joins.commitDecision({ userId: 'u2', teslaId: 'invited', info, hardwareId,
      observedMembers: await joins.membersForHardware(hardwareId), verifiedSiteId: 'new-site', fetchedAt: new Date() });
    await local.database.query(`UPDATE "User" SET auth_status='revoked' WHERE id='u1'`);
    expect(await sites.repairConnection('new-site')).toBe('u2');
    expect(await creator()).toBe('u1');
    await local.database.query(`DELETE FROM "User" WHERE id='u1'`);
    expect(await creator()).toBeNull();
  });

  it('records only the initial login import, never the account refreshing an existing site', async () => {
    const sites = new SiteRepo();
    await sites.upsertSite({ id: 'legacy', createdByUserId: 'u1' });
    await sites.upsertSite({ id: 'legacy', createdByUserId: 'u2' });
    await sites.upsertSite({ id: 's1', createdByUserId: 'u2' });
    expect((await local.database.query(`SELECT id, created_by_user_id FROM "Site" WHERE id IN ('legacy','s1') ORDER BY id`)).rows)
      .toEqual([{ id: 'legacy', created_by_user_id: 'u1' }, { id: 's1', created_by_user_id: null }]);
  });

  it('moves a broken connection to a usable member and leaves a healthy connection alone', async () => {
    const sites = new SiteRepo();
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u2', 'invited-id')`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      expect(await sites.repairConnection('s1')).toBeNull();
      await local.database.query(`UPDATE "User" SET auth_status='revoked', auth_lost_at=now()-interval '1 hour' WHERE id='u1'`);
      expect(await sites.repairConnection('s1')).toBe('u2');
      const row = (await local.database.query(`SELECT user_id, tesla_connection_user_id,
        connection_lost_at, connection_restored_at FROM "Site" WHERE id='s1'`)).rows[0];
      expect(row.user_id).toBe('u2');
      expect(row.tesla_connection_user_id).toBe('u2');
      expect(row.connection_lost_at).toBeInstanceOf(Date);
      expect(row.connection_restored_at).toBeInstanceOf(Date);
      expect(await new UserRepo().getAuthRestoredAtForSite('s1')).toEqual(row.connection_restored_at);
      expect(await sites.repairConnection('s1')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps Home data and account-specific resource IDs through failover and a stale re-invite', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    const users = new UserRepo();
    const joins = new SiteMembershipJoinRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      await db.query(`CREATE TABLE "Tariff" (id text PRIMARY KEY, site_id text REFERENCES "Site"(id) ON DELETE CASCADE);
        UPDATE "Site" SET created_by_user_id='u1' WHERE id='s1';
        UPDATE "SiteMember" SET tesla_energy_site_id='1001' WHERE site_id='s1';
        INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
          VALUES ('s1', 'u2', '2002', now() - interval '1 hour');
        UPDATE "Site" SET tesla_connection_user_id=NULL WHERE id='s2';
        UPDATE "SiteMember" SET user_id='u1', tesla_energy_site_id='1002' WHERE site_id='s2';
        UPDATE "Site" SET user_id='u1', tesla_connection_user_id='u1', tesla_hardware_id='hardware-2',
          json='{"id":"hardware-2"}' WHERE id='s2';
        INSERT INTO "EnergyDayArchive" (site_id, sample_count) VALUES ('s1', 288);
        INSERT INTO "Tariff" VALUES ('version-1', 's1')`);
      const parents = await parentLinks();
      const checkConnections = async (user: string, resource: string) => {
        expect(await parentLinks()).toEqual(parents);
        await expectConnectionParity();
        expect((await db.query(`SELECT s.id, c.account_id, c.resource_id FROM "Site" s
          JOIN "SystemConnection" c ON c.energy_system_id=s.id AND c.account_id=s.tesla_connection_user_id
          ORDER BY s.id`)).rows).toEqual([
          { id: 's1', account_id: user, resource_id: resource },
          { id: 's2', account_id: 'u1', resource_id: '1002' },
        ]);
        expect(await users.getTokensForSite('s1')).toMatchObject({ user_id: user, tesla_energy_site_id: resource });
        expect(await users.getTokensForSite('s2')).toMatchObject({ user_id: 'u1', tesla_energy_site_id: '1002' });
      };
      await checkConnections('u1', '1001');
      await db.query(`UPDATE "User" SET auth_status='revoked' WHERE id='u1'`);
      expect(await sites.repairAllConnections()).toBe(1);
      await checkConnections('u2', '2002');

      const hardwareId = 'hardware-1';
      const decision = {
        userId: 'u2', hardwareId, info: { id: hardwareId, site_name: 'Home' } as EnergySiteInfo,
        observedMembers: await joins.membersForHardware(hardwareId), verifiedSiteId: null,
      };
      const now = Date.now();
      await joins.commitDecision({ ...decision, teslaId: '2003', fetchedAt: new Date(now) });
      await checkConnections('u2', '2003');
      await joins.commitDecision({ ...decision, teslaId: '2002', fetchedAt: new Date(now - 60_000) });
      await checkConnections('u2', '2003');
      expect(await users.getTokensForSiteMember('s1', 'u1')).toMatchObject({ tesla_energy_site_id: '1001' });
      expect((await db.query(`SELECT s.created_by_user_id, a.sample_count, t.id AS version
        FROM "Site" s JOIN "EnergyDayArchive" a ON a.site_id=s.id JOIN "Tariff" t ON t.site_id=s.id
        WHERE s.id='s1'`)).rows).toEqual([{ created_by_user_id: 'u1', sample_count: 288, version: 'version-1' }]);
    } finally {
      vi.unstubAllEnvs();
      await db.query('DROP TABLE IF EXISTS "Tariff"');
    }
  });

  it('repairs all broken sites independently and converts a millisecond live stamp', async () => {
    const sites = new SiteRepo();
    const liveAt = Date.now() - 60_000;
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u2', 'invited-id')`);
    await local.database.query(`UPDATE "Site" SET last_live_refresh_at=$1 WHERE id='s1'`, [liveAt]);
    await local.database.query(`UPDATE "User" SET auth_status='revoked' WHERE id='u1'`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      expect(await sites.repairAllConnections()).toBe(1);
      const rows = (await local.database.query(`SELECT id, tesla_connection_user_id, connection_lost_at FROM "Site" ORDER BY id`)).rows;
      expect(rows[0].tesla_connection_user_id).toBe('u2');
      expect(rows[0].connection_lost_at.getTime()).toBeCloseTo(liveAt, -2);
      expect(rows[1].tesla_connection_user_id).toBe('u2');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('keeps known hardware when a routine site refresh supplies a blank ID', async () => {
    const sites = new SiteRepo();
    for (const id of ['', '   ', '\t']) {
      await sites.upsertSite({ id: 's1', json: { id } });
      expect((await local.database.query(`SELECT 1 FROM "Site" WHERE id='s1'
        AND tesla_hardware_id='hardware-1'`)).rowCount).toBe(1);
    }
  });

  it.each(['hardware', 'alias'])('blocks membership changes during a pause by %s', async match => {
    const db = local.database;
    try {
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='invite' WHERE site_id='s1'`);
      await db.query(`INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
        VALUES ($1, sha256(convert_to($2,'UTF8')), '', '[]')`,
      match === 'hardware' ? ['old', 'hardware-1'] : ['invite', 'other']);
      const code = (promise: Promise<unknown>) => promise.then(() => 'accepted', error => error.code);
      expect(await code(db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='replacement' WHERE site_id='s1'`))).toBe('GS001');
      expect(await code(new SiteRepo().assignSiteToUser('s1', 'u2'))).toBe('GS001');
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND user_id='u1' AND tesla_energy_site_id='invite'`)).rowCount).toBe(1);
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('shows only active, unsuspended members in People and restores them on return', async () => {
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      const db = local.database;
      const users = new UserRepo();
      const count = async () => (await users.getSiteMemberEmails('s1')).length;
      await db.query(`INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u2','other')`);
      expect(await count()).toBe(2);
      await db.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='u2'`);
      expect(await count()).toBe(1);
      await db.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE user_id='u2'`);
      expect(await count()).toBe(2);
      await db.query(`UPDATE "User" SET is_active=false WHERE id='u2'`);
      expect(await count()).toBe(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each([false, true])('accepts a newly proven alias unless a newer omission wins (%s)', async newer => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    const sites = new SiteRepo();
    const observed = new Date(Date.now() + 60000);
    try {
      await db.query(`INSERT INTO "ArchiveErasure" (site_id,hardware_digest,key_prefix,objects)
        VALUES ('old',sha256(convert_to('hardware-1','UTF8')),'','[]')`);
      const service = new SiteMembershipService({ getEnergySiteInfo: async () => {
        if (newer) await sites.suspendMember('s1', 'u1', 's1', new Date(+observed + 1));
        return { id: 'hardware-1' } as EnergySiteInfo;
      } }, { ensureSite: async () => undefined });
      await service.syncLogin('u1', [{ energy_site_id: 47 } as FleetProduct], observed);
      expect((await sites.getSiteIdsForTeslaIds(['s1'])).length).toBe(0);
      await db.query('TRUNCATE "ArchiveErasure"');
      expect((await sites.getSiteIdsForTeslaIds(['s1'])).length).toBe(newer ? 0 : 1);
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it.each([true, false])('denies omitted membership when sibling lookup fails (paused %s)', async paused => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    try {
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1';
        INSERT INTO "Site" (id,user_id) VALUES ('12','u1');
        INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('12','u1','12');
        INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('s1','','[]')`);
      if (!paused) await db.query('TRUNCATE "ArchiveErasure"');
      const service = new SiteMembershipService({ getEnergySiteInfo: async () => { throw new Error('unavailable'); } },
        { ensureSite: async () => undefined });
      const failed = await service.syncLogin('u1', [{ energy_site_id: 12 } as FleetProduct],
        new Date(Date.now() + 1000)).then(() => false, () => true);
      expect(failed).toBe(true);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND access_suspended_at IS NOT NULL`)).rowCount).toBe(1);
      await db.query('TRUNCATE "ArchiveErasure"');
      expect((await new SiteRepo().getSiteIdsForTeslaIds(['20'])).length).toBe(0);
      expect((await new SiteRepo().getSiteIdsForTeslaIds(['12'])).length).toBe(1);
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it.each(['legacy', 'shared'])('keeps a missing member suspended after verification in %s mode', async mode => {
    const db = local.database;
    const sites = new SiteRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', String(mode === 'shared'));
    try {
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1';
        INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u2','30');
        INSERT INTO "ArchiveErasure" (site_id,hardware_digest,key_prefix,objects)
          VALUES ('old',sha256(convert_to('hardware-1','UTF8')),'','[]')`);
      const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
      const service = new SiteMembershipService({ getEnergySiteInfo: async () => { throw new Error('unexpected'); } },
        { ensureSite: async () => undefined });
      const login = (ids: number[], offset: number) => mode === 'legacy'
        ? sites.removeSitesMissingFromTesla('u1', ids.map(String), new Date(Date.now() + offset))
        : service.syncLogin('u1', ids.map(energy_site_id => ({ energy_site_id } as FleetProduct)), new Date(Date.now() + offset));
      await login([], 60000);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect((await sites.getSiteSummariesForUser('u1')).length).toBe(0);
      expect((await sites.getSiteIdsForTeslaIds(['20'])).length).toBe(0);
      expect((await sites.getSiteIdsForTeslaIds(['30'])).length).toBe(1);
      await login([20], 120000);
      expect((await sites.getSiteSummariesForUser('u1')).length).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it.each(['legacy', 'shared'])('preserves uncertain ownership with incomplete hardware in %s mode', async mode => {
    const db = local.database;
    const sites = new SiteRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', String(mode === 'shared'));
    try {
      await db.query(`UPDATE "Site" SET tesla_hardware_id=NULL WHERE id='s1';
        INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
        VALUES ('10', sha256(convert_to('replacement','UTF8')), '', '[]')`);
      const observed = new Date(Date.now() + 1000);
      if (mode === 'legacy') {
        await sites.removeSitesMissingFromTesla('u1', ['10'], observed);
      } else {
        const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
        const service = new SiteMembershipService({ getEnergySiteInfo: async () => ({ id: 'replacement' } as EnergySiteInfo) },
          { ensureSite: async () => undefined });
        await service.syncLogin('u1', [{ energy_site_id: 10 } as FleetProduct], observed);
      }
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND access_suspended_at IS NOT NULL`)).rowCount).toBe(1);
      expect((await sites.getSiteSummariesForUser('u1')).length).toBe(0);
      await sites.removeSitesMissingFromTesla('u1', ['s1'], new Date(+observed + 1000));
      expect((await sites.getSiteSummariesForUser('u1')).length).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('preserves a legacy owner and connection when a paused Powerwall is re-invited', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'false');
    try {
      await db.query(`INSERT INTO "Site" (id, user_id) VALUES ('20', 'u1');
        INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ('20','u1','20');
        INSERT INTO "ArchiveErasure" (site_id, hardware_digest, alias_digests, key_prefix, objects)
        VALUES ('10', sha256(convert_to('hardware-1','UTF8')), ARRAY[sha256(convert_to('11','UTF8'))], '', '[]')`);
      for (const id of ['', '   ', '\t', 'different-hardware']) {
        const code = await sites.upsertSite({ id: 's1', json: { id } })
          .then(() => 'accepted', error => error.code);
        expect(code).toBe('GS001');
        expect(await sites.pausedSiteIds(['s1'])).toEqual(['s1']);
      }
      expect(await sites.removeSitesMissingFromTesla('u1', ['11', '20'], new Date(Date.now() + 1000))).toEqual([]);
      expect((await sites.pausedSiteIds(['10', '11', '20', 's1'])).sort()).toEqual(['10', '11', 's1']);
      expect(await sites.getSiteIdsForTeslaIds(['s1', '20'])).toEqual(['20']);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect((await sites.getSiteIdsForTeslaIds(['s1', '20'])).sort()).toEqual(['20', 's1']);
      expect((await db.query(`SELECT 1 FROM "Site" WHERE id='s1' AND user_id='u1'
        AND tesla_connection_user_id='u1' AND orphaned_at IS NULL`)).rowCount).toBe(1);
    } finally {
      vi.unstubAllEnvs();
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('keeps healthy homes when Tesla cannot look up a paused home or its alias', async () => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`INSERT INTO "ArchiveErasure" (site_id, alias_digests, key_prefix, objects)
      VALUES ('10', ARRAY[sha256(convert_to('11', 'UTF8'))], '', '[]');
      UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
    try {
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => { throw new Error('site info unavailable'); },
      }, { ensureSite: async () => undefined });
      const paused = vi.fn();
      const products = [10, 11, 20].map(energy_site_id => ({ energy_site_id } as FleetProduct));
      expect(await service.syncLogin('u1', products, new Date(), paused)).toEqual(['s1']);
      expect(paused).toHaveBeenCalledTimes(2);
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('ignores a late hardware response after a remap or another successful lookup', async () => {
    const joins = new SiteMembershipJoinRepo();
    await local.database.query(`UPDATE "Site" SET tesla_hardware_id='   ' WHERE id='s1'`);
    await joins.recordMissingHardware('s1', 'u1', 'obsolete', 'wrong');
    expect((await joins.membersForUser('u1'))[0].missing_hardware).toBe(true);
    await joins.recordMissingHardware('s1', 'u1', 's1', 'current');
    await joins.recordMissingHardware('s1', 'u1', 's1', 'late');
    expect((await local.database.query(`SELECT 1 FROM "Site" WHERE id='s1' AND tesla_hardware_id='current'`)).rowCount).toBe(1);
  });

  it.each(['return', 'remove'])('suspends only the uncertain member until Tesla confirms %s', async outcome => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1';
        INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u2','30');
        INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('10','','[]')`);
      const sites = new SiteRepo();
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => { throw new Error('unavailable'); },
      }, { ensureSite: async () => undefined });
      const visible = async (user: string) => (await sites.getSiteSummariesForUser(user)).some(s => s.id === 's1');
      const login = (ids: number[], offset: number) => service.syncLogin('u1',
        ids.map(energy_site_id => ({ energy_site_id } as FleetProduct)), new Date(Date.now() + offset));
      expect(await login([10], 60000)).toEqual([]);
      expect(await visible('u1')).toBe(false);
      expect(await visible('u2')).toBe(true);
      expect((await db.query(`SELECT 1 FROM "Site" WHERE id='s1' AND tesla_connection_user_id='u2'`)).rowCount).toBe(1);
      expect(await sites.getSiteIdsForTeslaIds(['20'])).toEqual([]);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE user_id='u1' AND site_id='s1'`)).rowCount).toBe(1);
      expect(await login([20], 0)).toEqual([]);
      expect(await visible('u1')).toBe(false);
      const restored = outcome === 'return';
      expect(await login(restored ? [20] : [], 120000)).toEqual(restored ? ['s1'] : []);
      expect(await visible('u1')).toBe(restored);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE user_id='u1' AND site_id='s1'`)).rowCount).toBe(restored ? 1 : 0);
    } finally {
      vi.unstubAllEnvs();
      await db.query('TRUNCATE "ArchiveErasure"');
    }
  });

  it('retains the original mapping across repeated incomplete imports until a definite absence', async () => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean);
      UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
    try {
      const service = new SiteMembershipService({ getEnergySiteInfo: async () => ({} as EnergySiteInfo) },
        { ensureSite: async () => undefined });
      const login = (ids: number[], offset: number) => service.syncLogin('u1',
        ids.map(energy_site_id => ({ energy_site_id } as FleetProduct)), new Date(Date.now() + offset));
      const suspended = async () => (await db.query(`SELECT 1 FROM "SiteMember"
        WHERE site_id='s1' AND user_id='u1' AND access_suspended_at IS NOT NULL`)).rowCount;
      expect(await login([12], 1000)).toEqual(['12']);
      expect(await suspended()).toBe(1);
      expect(await login([12], 2000)).toEqual(['12']);
      expect(await suspended()).toBe(1);
      await login([], 3000);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND user_id='u1'`)).rowCount).toBe(0);
    } finally {
      await db.query('DROP TABLE "Tariff"');
    }
  });

  it.each([true, false])('preserves the original hold across late identification (original hardware known %s)', async known => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean);
      UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
    try {
      if (!known) await db.query(`UPDATE "Site" SET tesla_hardware_id=NULL WHERE id='s1'`);
      const repo = new BatteryHoldRepo();
      const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
        parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
      let identified = false;
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => (identified ? { id: 'hardware-1' } : {}) as EnergySiteInfo,
      }, { ensureSite: async () => undefined });
      const login = (offset: number) => service.syncLogin('u1',
        [{ energy_site_id: 12 } as FleetProduct], new Date(Date.now() + offset));
      await login(1000);
      await login(2000);
      const { parkBattery } = await import('./battery-hold-service');
      const write = vi.fn(async () => { throw new Error('Unexpected reserve command'); });
      const client = {
        getLiveStatus: async () => ({ percentage_charged: 99, load_power: 450 }),
        getEnergySiteInfo: async () => ({ backup_reserve_percent: 100 }),
        setBackupReserve: write,
      };
      const verifyRollback = async (offset: number) => {
        await new SiteRepo().removeSitesMissingFromTesla('u1', ['12'], new Date(Date.now() + offset));
        const result = await parkBattery({ siteId: '12', userId: 'u1', repo, client: client as never });
        expect(write.mock.calls.length).toBe(0);
        expect(result.status).toBe('error');
        expect((await new SiteRepo().getSiteIdsForTeslaIds(['20'])).length).toBe(0);
        expect((await repo.getRestoreCandidates(hold.id)).includes('u1')).toBe(true);
        expect((await repo.getActiveHoldForClaim(known ? 'hardware-1' : 'site:s1'))?.id === hold.id).toBe(true);
        expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND user_id='u1' AND access_suspended_at IS NOT NULL`)).rowCount).toBe(1);
      };
      await verifyRollback(2500);
      identified = true;
      await login(3000);
      await login(4000);
      await verifyRollback(5000);
    } finally {
      await db.query('DROP TABLE "Tariff"');
    }
  });

  it('rechecks a completed import with missing hardware and pauses only the newly matched home', async () => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean);
      INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
        VALUES ('old', sha256(convert_to('late-hardware','UTF8')), '', '[]');
      UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
    try {
      let lookups = 0;
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => (++lookups <= 2 ? {} : { id: 'late-hardware' }) as EnergySiteInfo,
      }, { ensureSite: async id => {
        await db.query('INSERT INTO "Tariff" VALUES ($1, true)', [id]);
        return undefined;
      } });
      const notice = vi.fn();
      const login = () => service.syncLogin('u1', [12, 20].map(energy_site_id => ({ energy_site_id } as FleetProduct)),
        new Date(), notice);
      expect(await login()).toEqual(['12', 's1']);
      expect(await login()).toEqual(['12', 's1']);
      expect(await login()).toEqual(['s1']);
      expect(notice).toHaveBeenCalledTimes(1);
      expect(await new SiteRepo().pausedSiteIds(['12'])).toEqual(['12']);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect(await login()).toEqual(['12', 's1']);
      expect(await login()).toEqual(['12', 's1']);
      expect(lookups).toBe(4);
    } finally {
      await db.query('DROP TABLE "Tariff"; TRUNCATE "ArchiveErasure"');
    }
  });

  it('hides an already imported home as soon as hardware matches, then restores its original membership', async () => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean);
      INSERT INTO "ArchiveErasure" (site_id, key_prefix, objects) VALUES ('10', '', '[]');
      UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      const sites = new SiteRepo();
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => ({ id: 'learned-later' } as EnergySiteInfo),
      }, { ensureSite: async id => {
        await db.query('INSERT INTO "Tariff" VALUES ($1, true)', [id]);
        return undefined;
      } });
      const paused = vi.fn();
      const login = (...ids: number[]) => service.syncLogin('u1',
        ids.map(energy_site_id => ({ energy_site_id } as FleetProduct)), new Date(), paused);
      const visible = async () => (await sites.getSiteSummariesForUser('u1')).map(s => s.id);
      expect(await login(12, 20)).toEqual(['12', 's1']);
      const hold = await repo.createHold({ siteId: '12', originalReserve: 20, targetReserve: 100,
        parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='30' WHERE site_id='s2';
        UPDATE "SiteMember" SET tesla_energy_site_id='13' WHERE site_id='12'`);
      expect(await login(10, 20)).toEqual(['s1']);
      expect((await repo.getActiveHoldForClaim('learned-later'))?.id).toBe(hold.id);
      const other = new SiteMembershipService({
        getEnergySiteInfo: async () => { throw new Error('site info unavailable'); },
      }, { ensureSite: async () => undefined });
      const notice = vi.fn();
      expect(await other.syncLogin('u2', [12, 13, 30].map(energy_site_id => ({ energy_site_id } as FleetProduct)),
        new Date(), notice)).toEqual(['s2']);
      expect(notice).toHaveBeenCalledTimes(2);
      expect(await login(12, 10, 20)).toEqual(['s1']);
      expect(await login(12, 20)).toEqual(['s1']);
      expect(paused.mock.calls.length).toBeGreaterThanOrEqual(2);
      expect(await visible()).toEqual(['s1']);
      expect(await sites.getSiteIdsForTeslaIds(['12', '20'])).toEqual(['s1']);
      expect((await db.query(`SELECT 1 FROM "SiteMember" m JOIN "Site" s ON s.id=m.site_id
        WHERE s.id='12' AND m.user_id='u1' AND s.tesla_connection_user_id='u1'`)).rowCount).toBe(1);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      await db.query(`UPDATE "SiteMember" SET tesla_energy_site_id='12' WHERE site_id='12'`);
      expect(await visible()).toEqual(['12', 's1']);
      expect(await login(12, 20)).toEqual(['12', 's1']);
    } finally {
      vi.unstubAllEnvs();
      await db.query('DROP TABLE "Tariff"; TRUNCATE "ArchiveErasure"');
    }
  });

  it.each(['canonical', 'alias'])('learns missing hardware from a rejected %s ID before a re-invite', async source => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query('CREATE TABLE "Tariff" (site_id text, is_current boolean)');
    try {
      await db.query(`INSERT INTO "ArchiveErasure" (site_id, alias_digests, key_prefix, objects)
        VALUES ('10', ARRAY[sha256(convert_to('11', 'UTF8'))], '', '[]');
        UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => ({ id: 'newly-known' } as EnergySiteInfo),
      }, { ensureSite: async () => undefined });
      const paused = vi.fn();
      const login = (id: number) => service.syncLogin('u1',
        [id, 20].map(energy_site_id => ({ energy_site_id } as FleetProduct)), new Date(), paused);
      expect(await login(source === 'canonical' ? 10 : 11)).toEqual(['s1']);
      expect(await login(12)).toEqual(['s1']);
      expect(paused).toHaveBeenCalledTimes(2);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE tesla_energy_site_id='12'`)).rowCount).toBe(0);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect(await login(12)).toEqual(['12', 's1']);
    } finally {
      await db.query('DROP TABLE "Tariff"; TRUNCATE "ArchiveErasure"');
    }
  });

  it.each(['join', 'import'])('keeps an alias learned on %s paused until verification without hardware on retry', async stage => {
    const db = local.database;
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await db.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean)`);
    try {
      await db.query(`INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
        VALUES ('old', sha256(convert_to('paused-hardware', 'UTF8')), '', '[]');
        UPDATE "SiteMember" SET tesla_energy_site_id='20' WHERE site_id='s1'`);
      const sites = new SiteRepo();
      let imports = 0;
      let lookups = 0;
      const service = new SiteMembershipService({
        getEnergySiteInfo: async () => (++lookups === 1 && stage === 'join' ? { id: 'paused-hardware' } : {}) as EnergySiteInfo,
      }, {
        ensureSite: async id => {
          await sites.upsertSite({ id, json: ++imports === 1 && stage === 'import' ? { id: 'paused-hardware' } : {} });
          return undefined;
        },
      });
      const products = [10, 20].map(energy_site_id => ({ energy_site_id } as FleetProduct));
      const paused = vi.fn();
      const login = () => service.syncLogin('u1', products, new Date(), paused);
      for (let n = 0; n < 2; n++) {
        expect(await login()).toEqual(['s1']);
        expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='10'`)).rowCount).toBe(0);
        expect((await db.query(`SELECT 1 FROM home_membership_comparison WHERE site_id='10'`)).rowCount).toBe(0);
      }
      expect(paused).toHaveBeenCalledTimes(2);
      expect(imports).toBe(stage === 'import' ? 1 : 0);
      await db.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect(await login()).toEqual(['10', 's1']);
    } finally {
      await db.query('DROP TABLE "Tariff"; TRUNCATE "ArchiveErasure"');
    }
  });

  it('revokes only the paused unfinished mapping, preserving newer or completed imports', async () => {
    const sites = new SiteRepo();
    const observed = new Date(Date.now() + 60_000);
    await local.database.query(`CREATE TABLE "Tariff" (site_id text, is_current boolean)`);
    try {
      await sites.touchMember('s1', 'u1', 's1', observed);
      expect(await sites.removePausedPlaceholder('s1', 'u1', new Date(+observed - 1))).toBe(false);
      await local.database.query(`INSERT INTO "Tariff" VALUES ('s1', true)`);
      expect(await sites.removePausedPlaceholder('s1', 'u1', observed)).toBe(false);
      await local.database.query('DELETE FROM "Tariff"');
      expect(await sites.removePausedPlaceholder('s1', 'u1', observed)).toBe(true);
      expect((await local.database.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1'`)).rowCount).toBe(0);
      expect((await local.database.query(`SELECT 1 FROM "Site" WHERE id='s1' AND user_id IS NULL
        AND tesla_connection_user_id IS NULL AND orphaned_at IS NOT NULL`)).rowCount).toBe(1);
    } finally {
      await local.database.query('DROP TABLE "Tariff"');
    }
  });

  it('removes the provisional creator HomeMembership when rolling back a paused placeholder', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    const joins = new SiteMembershipJoinRepo();
    const observed = new Date(Date.now() + 60_000);
    await db.query('CREATE TABLE "Tariff" (site_id text, is_current boolean)');
    try {
      await joins.commitDecision({
        userId: 'u1', teslaId: 'paused-fresh', info: { site_name: 'Paused' } as EnergySiteInfo,
        hardwareId: null, observedMembers: [], verifiedSiteId: null, fetchedAt: observed,
      });
      // seed_home_creator created an explicit Admin HomeMembership for the fresh placeholder.
      expect((await db.query(`SELECT role, basis, legacy_access, candidate_access
        FROM home_membership_comparison WHERE site_id='paused-fresh' AND account_id='u1'`)).rows)
        .toEqual([{ role: 'admin', basis: 'explicit', legacy_access: true, candidate_access: true }]);

      // Completed imports keep their HomeMembership; removePausedPlaceholder refuses.
      await db.query(`INSERT INTO "Tariff" VALUES ('paused-fresh', true)`);
      expect(await sites.removePausedPlaceholder('paused-fresh', 'u1', observed)).toBe(false);
      expect((await db.query(`SELECT 1 FROM home_membership_comparison WHERE site_id='paused-fresh'`)).rowCount).toBe(1);
      await db.query('DELETE FROM "Tariff"');

      // Rolling back an unfinished paused placeholder removes the provisional explicit Admin too,
      // while leaving u1's unrelated Home membership on s1 untouched.
      expect(await sites.removePausedPlaceholder('paused-fresh', 'u1', observed)).toBe(true);
      expect((await db.query(`SELECT 1 FROM "SiteMember" WHERE site_id='paused-fresh'`)).rowCount).toBe(0);
      expect((await db.query(`SELECT 1 FROM home_membership_comparison WHERE site_id='paused-fresh'`)).rowCount).toBe(0);
      expect((await db.query(`SELECT created_by_user_id FROM "Site" WHERE id='paused-fresh'`)).rows)
        .toEqual([{ created_by_user_id: null }]);
      expect((await db.query(`SELECT legacy_access, candidate_access FROM home_membership_comparison
        WHERE site_id='s1' AND account_id='u1'`)).rows)
        .toEqual([{ legacy_access: true, candidate_access: true }]);
    } finally {
      await db.query('DROP TABLE "Tariff"');
    }
  });

  it('removes only an older missing mapping and clears the departing member’s devices', async () => {
    const sites = new SiteRepo();
    const stale = new Date(Date.now() - 60_000);
    const current = new Date(Date.now() + 60_000);
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u2', 'invited-id')`);
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: current });
    await local.database.query(`INSERT INTO "BatteryHoldActivity"
      (hold_id, user_id, registration_id, push_token, apns_environment, expires_at)
      VALUES ($1, 'u1', $2, 'push-token', 'sandbox', $3)`, [hold.id, randomUUID(), current]);
    await local.database.query(`INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id)
      VALUES ('s1', 'u1')`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', stale)).toBe(false);
      expect(await sites.touchMember('s1', 'u1', 's1', current)).toBe(true);
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date(Date.now() + 120_000))).toBe(true);
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date(Date.now() + 180_000))).toBe(false);
      const members = (await local.database.query(`SELECT user_id FROM "SiteMember" WHERE site_id='s1'`)).rows;
      expect(members.map(row => row.user_id)).toEqual(['u2']);
      const activity = (await local.database.query(`SELECT delivery_state, push_token FROM "BatteryHoldActivity"`)).rows[0];
      expect(activity).toEqual({ delivery_state: 'disabled', push_token: null });
      expect((await local.database.query(`SELECT count(*)::int AS n FROM "TrmnlInstallation"`)).rows[0].n).toBe(0);
      expect((await local.database.query(`SELECT status FROM "BatteryHold" WHERE id=$1`, [hold.id])).rows[0].status).toBe('active');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('ends an active hold when the last member leaves without sending a command', async () => {
    const sites = new SiteRepo();
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date(Date.now() + 60_000))).toBe(true);
      const row = (await local.database.query(`SELECT status, restore_reason FROM "BatteryHold" WHERE id=$1`, [hold.id])).rows[0];
      expect(row).toEqual({ status: 'cancelled', restore_reason: 'no_members' });
      expect((await local.database.query(`SELECT id FROM "Site" WHERE id='s1'`)).rows).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('stamps orphaned_at when the last member leaves, clears it on rejoin, and decouples hardware on fresh site creation', async () => {
    const sites = new SiteRepo();
    const joins = new SiteMembershipJoinRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      await local.database.query(`DELETE FROM "Site" WHERE id = 's2'`);
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date(Date.now() + 60_000))).toBe(true);
      const orphaned = (await local.database.query<{ orphaned_at: Date | null; tesla_hardware_id: string | null }>(
        `SELECT orphaned_at, tesla_hardware_id FROM "Site" WHERE id = 's1'`)).rows[0];
      expect(orphaned.orphaned_at).toBeInstanceOf(Date);
      expect(orphaned.tesla_hardware_id).toBe('hardware-1');

      const info = { id: 'hardware-1', site_name: 'Home' } as EnergySiteInfo;
      await joins.commitDecision({ userId: 'u1', teslaId: 's1', info,
        hardwareId: 'hardware-1', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() });
      const rejoined = (await local.database.query<{ orphaned_at: Date | null }>(
        `SELECT orphaned_at FROM "Site" WHERE id = 's1'`)).rows[0];
      expect(rejoined.orphaned_at).toBeNull();

      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date(Date.now() + 120_000))).toBe(true);
      const fresh = await joins.commitDecision({ userId: 'u2', teslaId: 'buyer-site', info,
        hardwareId: 'hardware-1', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() });
      expect(fresh).toEqual({ kind: 'fresh', siteId: 'buyer-site' });
      const decoupled = (await local.database.query<{ orphaned_at: Date | null; tesla_hardware_id: string | null }>(
        `SELECT orphaned_at, tesla_hardware_id FROM "Site" WHERE id = 's1'`)).rows[0];
      expect(decoupled.orphaned_at).toBeInstanceOf(Date);
      expect(decoupled.tesla_hardware_id).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('removes a dead sole member when another site with the same hardware has a live survivor', async () => {
    const sites = new SiteRepo();
    await local.database.query(`UPDATE "User" SET auth_status = 'revoked',
      auth_lost_at = now() - interval '15 days' WHERE id = 'u1'`);
    await local.database.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at = now() - interval '15 days'
      WHERE site_id = 's1' AND user_id = 'u1'`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      // s2 shares hardware-1 and u2 was seen recently, so u1 on s1 can be cleaned up.
      expect(await sites.removeDeadMember('s1', 'u1', 's1')).toBe(true);
      const s1 = (await local.database.query<{ orphaned_at: Date | null; tesla_hardware_id: string | null }>(
        `SELECT orphaned_at, tesla_hardware_id FROM "Site" WHERE id = 's1'`)).rows[0];
      expect(s1.orphaned_at).toBeInstanceOf(Date);
      expect(s1.tesla_hardware_id).toBeNull();
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('purges memberless sites orphaned for more than 30 days along with archives and summaries', async () => {
    const sites = new SiteRepo();
    await local.database.query(`DELETE FROM "SiteMember" WHERE site_id = 's1'`);
    await local.database.query(`UPDATE "Site" SET user_id = NULL, tesla_connection_user_id = NULL,
      tesla_hardware_id = NULL, orphaned_at = now() - interval '31 days' WHERE id = 's1'`);
    const archive = await local.database.query<{ id: number }>(
      `INSERT INTO "EnergyDayArchive" (site_id, sample_count, status) VALUES ('s1', 12, 'complete') RETURNING id`);
    await local.database.query(
      `INSERT INTO "EnergyDaySummary" (site_id, archive_id) VALUES ('s1', $1)`, [archive.rows[0].id]);
    await local.database.query(`INSERT INTO "TrmnlInstallation" (site_id) VALUES ('s1')`);

    // A site with an active start claim is skipped until the claim expires.
    await local.database.query(`INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at)
      VALUES ('site:s1', $1, now() + interval '1 minute')`, [randomUUID()]);
    expect(await sites.purgeOrphanedSites()).toEqual([]);

    await local.database.query(`DELETE FROM "BatteryHoldStartClaim" WHERE claim_key = 'site:s1'`);
    expect(await sites.purgeOrphanedSites()).toEqual(['s1']);
    expect((await local.database.query(`SELECT id FROM "Site" WHERE id = 's1'`)).rows).toHaveLength(0);
    expect((await local.database.query(`SELECT id FROM "EnergyDayArchive" WHERE site_id = 's1'`)).rows).toHaveLength(0);
    expect((await local.database.query(`SELECT id FROM "EnergyDaySummary" WHERE site_id = 's1'`)).rows).toHaveLength(0);
    expect((await local.database.query(`SELECT id FROM "TrmnlInstallation" WHERE site_id = 's1'`)).rows).toHaveLength(0);
  });

  it('keeps recently orphaned and still-membered sites when purging', async () => {
    const sites = new SiteRepo();
    await local.database.query(`UPDATE "Site" SET orphaned_at = now() - interval '31 days' WHERE id = 's1'`);
    await local.database.query(`INSERT INTO "Site" (id, orphaned_at) VALUES ('recent', now() - interval '5 days')`);
    expect(await sites.purgeOrphanedSites()).toEqual([]);
  });

  it('keeps a sole dead member but removes one after another member is seen alive', async () => {
    const sites = new SiteRepo();
    await local.database.query(`UPDATE "User" SET auth_status='revoked',
      auth_lost_at=now()-interval '15 days' WHERE id='u1'`);
    await local.database.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '15 days'
      WHERE site_id='s1' AND user_id='u1'`);
    // No other site shares the hardware, so u1 is a true sole member.
    await local.database.query(`DELETE FROM "Site" WHERE id = 's2'`);
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    try {
      expect(await sites.removeDeadMember('s1', 'u1', 's1')).toBe(false);
      await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
        VALUES ('s1', 'u2', 'invited-id')`);
      await local.database.query(`INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES ('s1','u1');
        INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
        VALUES ('old', sha256(convert_to('hardware-1','UTF8')), '', '[]')`);
      expect(await sites.removeDeadMember('s1', 'u1', 's1')).toBe(false);
      expect(await sites.removeMemberIfMissing('s1', 'u1', 's1', new Date())).toBe(false);
      expect((await local.database.query(`SELECT 1 FROM "TrmnlInstallation" WHERE site_id='s1'`)).rowCount).toBe(1);
      await local.database.query(`UPDATE "ArchiveErasure" SET verified_at=now(), site_id=NULL, key_prefix=NULL,
        hardware_digest=NULL, alias_digests=NULL, objects=NULL, retry_at=NULL, checked_count=0`);
      expect(await sites.removeDeadMember('s1', 'u1', 's1')).toBe(true);
      expect((await local.database.query(`SELECT user_id, tesla_connection_user_id FROM "Site" WHERE id='s1'`)).rows[0])
        .toEqual({ user_id: 'u2', tesla_connection_user_id: 'u2' });
    } finally {
      await local.database.query('TRUNCATE "ArchiveErasure"');
      vi.unstubAllEnvs();
    }
  });

  it('keeps explicit unmapped reads across rollback and honors suspension, erasure and removal', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    const visible = async () => (await sites.getSiteSummariesForUser('u2')).find(s => s.id === 's1');
    try {
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      await db.query(`INSERT INTO "HomeMembership" (home_id, account_id, role, basis, confirmed_by_account_id)
        SELECT home_id, 'u2', 'member', 'explicit', 'u1' FROM "HomeMembership" WHERE account_id='u1'`);
      expect(await visible()).toBeUndefined();
      for (const mode of ['home', 'compat']) {
        vi.stubEnv('HOME_MEMBERSHIP_READS', mode);
        expect(await visible()).toMatchObject({ id: 's1', readOnly: true });
        expect(await new UserRepo().getTokensForSiteMember('s1', 'u2', true)).toBeNull();
        await db.query(`UPDATE "HomeMembership" SET suspended_at=now() WHERE basis='explicit'`);
        expect(await visible()).toBeUndefined();
        await db.query(`UPDATE "HomeMembership" SET suspended_at=NULL WHERE basis='explicit'`);
        await db.query(`INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('s1','','[]')`);
        expect(await visible()).toBeUndefined();
        await db.query('TRUNCATE "ArchiveErasure"');
      }
      await db.query(`DELETE FROM "SiteMember" WHERE site_id='s1';
        UPDATE "Site" SET orphaned_at=now()-interval '31 days' WHERE id='s1'`);
      expect(await sites.purgeOrphanedSites()).toEqual([]);
      expect(await visible()).toBeDefined();
      await db.query(`INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
        SELECT home_id,account_id FROM "HomeMembership" WHERE basis='explicit'`);
      expect(await visible()).toBeUndefined();
    } finally {
      await db.query('TRUNCATE "ArchiveErasure"');
      vi.unstubAllEnvs();
    }
  });

  it('rechecks a mapped member on each read, including after removal with a stale mapping', async () => {
    const db = local.database;
    const sites = new SiteRepo();
    try {
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'home');
      expect(await sites.getSiteSummariesForUser('u1')).toMatchObject([{ id: 's1', readOnly: false }]);
      await db.query(`UPDATE "HomeMembership" SET verified_until=now() WHERE account_id='u1'`);
      expect(await sites.getSiteSummariesForUser('u1')).toEqual([]);
      expect(await new UserRepo().getTokensForSiteMember('s1', 'u1', true)).toBeNull();
      expect(await new UserRepo().getTokensForSiteMember('s1', 'u1')).toBeTruthy();
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'compat');
      expect(await sites.getSiteSummariesForUser('u1')).toHaveLength(1);
      await db.query(`INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
        SELECT home_id,account_id FROM "HomeMembership" WHERE account_id='u1'`);
      expect(await sites.getSiteSummariesForUser('u1')).toEqual([]);
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'home');
      expect(await sites.getSiteSummariesForUser('u1')).toEqual([]);
    } finally { vi.unstubAllEnvs(); }
  });

  it.each([false, true])('requires explicit access when automatic joins are off (legacy return: %s)', async returning => {
    const joins = new SiteMembershipJoinRepo();
    try {
      vi.stubEnv('HOME_AUTOMATIC_JOINS', 'off');
      await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u3', 'r3')`);
      if (returning) await local.database.query(`
        UPDATE "User" SET auth_status='active', tesla_credential_generation=1 WHERE id='u3';
        INSERT INTO "LegacyCutoff" DEFAULT VALUES;
        INSERT INTO "LegacyCutoffAccount"(account_id,credential_generation,activated_at) VALUES ('u3',0,now()-interval '1 minute')`);
      const decision = { userId: 'u3', teslaId: 'invited', hardwareId: 'hardware-1', fetchedAt: new Date(),
        info: { id: 'hardware-1' } as EnergySiteInfo, verifiedSiteId: 's1',
        observedMembers: await joins.membersForHardware('hardware-1') };
      expect(await joins.commitDecision(decision)).toEqual({ kind: 'blocked' });
      expect(await joins.membersForUser('u3')).toEqual([]);
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'home');
      await local.database.query(`INSERT INTO "HomeMembership" (home_id,account_id,role,basis,confirmed_by_account_id)
        SELECT home_id,'u3','member','explicit','u1' FROM "HomeMembership" WHERE account_id='u1'`);
      const sites = new SiteRepo();
      expect(await sites.getSiteSummariesForUser('u3')).toMatchObject([{ id: 's1', readOnly: true }]);
      expect(await joins.commitDecision(decision)).toEqual({ kind: 'joined', siteId: 's1' });
      expect(await sites.getSiteSummariesForUser('u3')).toMatchObject([{ id: 's1', readOnly: false }]);
      await local.database.query(`DELETE FROM "SiteMember" WHERE user_id='u3'`);
      expect(await sites.getSiteSummariesForUser('u3')).toMatchObject([{ id: 's1', readOnly: true }]);
      await local.database.query(`INSERT INTO "HomeMembershipRemoval" (home_id,account_id)
        SELECT home_id,account_id FROM "HomeMembership" WHERE account_id='u3'`);
      expect(await joins.commitDecision({ ...decision, teslaId: 'replacement' })).toEqual({ kind: 'blocked' });
      expect(await joins.commitDecision({ ...decision, userId: 'u1', teslaId: 's1' })).toEqual({ kind: 'mapped', siteId: 's1' });
    } finally { vi.unstubAllEnvs(); }
  });

  it('joins a verified home, updates a re-invite, and retries when the checked set changes', async () => {
    const joins = new SiteMembershipJoinRepo();
    await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u3', 'r3'), ('u4', 'r4')`);
    const info = { id: 'hardware-1', site_name: 'Home' } as EnergySiteInfo;
    const fetchedAt = new Date();
    const observed = await joins.membersForHardware('hardware-1');
    const joined = await joins.commitDecision({ userId: 'u3', teslaId: 'invited-id', info,
      hardwareId: 'hardware-1', observedMembers: observed, verifiedSiteId: 's1', fetchedAt });
    expect(joined).toEqual({ kind: 'joined', siteId: 's1' });
    expect((await joins.membersForUser('u3')).find(member => member.site_id === 's1')?.tesla_energy_site_id).toBe('invited-id');
    const reinvite = await joins.commitDecision({ userId: 'u3', teslaId: 'new-invite-id', info,
      hardwareId: 'hardware-1', observedMembers: observed, verifiedSiteId: null, fetchedAt });
    expect(reinvite).toEqual({ kind: 'reinvite', siteId: 's1' });
    expect((await joins.membersForUser('u3')).find(member => member.site_id === 's1')?.tesla_energy_site_id).toBe('new-invite-id');

    const stale = await joins.commitDecision({ userId: 'u4', teslaId: 'third-id', info,
      hardwareId: 'hardware-1', observedMembers: observed, verifiedSiteId: 's1', fetchedAt });
    expect(stale).toEqual({ kind: 'retry' });
    expect((await local.database.query(`SELECT count(*)::int AS n FROM "SiteMember" WHERE user_id='u4'`)).rows[0].n).toBe(0);
  });

  it('creates a fresh site and mapping under the hardware lock', async () => {
    const joins = new SiteMembershipJoinRepo();
    const info = { id: 'new-hardware', site_name: 'New Home', installation_time_zone: 'America/Chicago' } as EnergySiteInfo;
    const result = await joins.commitDecision({ userId: 'u1', teslaId: 'new-tesla-id', info,
      hardwareId: 'new-hardware', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() });
    expect(result).toEqual({ kind: 'fresh', siteId: 'new-tesla-id' });
    const row = (await local.database.query(`SELECT s.user_id, s.tesla_connection_user_id,
      s.tesla_hardware_id, s.json, m.tesla_energy_site_id FROM "Site" s
      JOIN "SiteMember" m ON m.site_id=s.id WHERE s.id='new-tesla-id'`)).rows[0];
    expect(row).toEqual({ user_id: 'u1', tesla_connection_user_id: 'u1',
      tesla_hardware_id: 'new-hardware', json: {}, tesla_energy_site_id: 'new-tesla-id' });
  });

  it('leaves anyone who returned or left out of the reconnect notices', async () => {
    const db = local.database;
    await db.query(`DELETE FROM "SiteMember"; DELETE FROM "HomeMembership";
      UPDATE "Site" SET user_id=NULL, legacy_retired_at=now(), tesla_hardware_id=id;
      UPDATE "User" SET auth_status='revoked', tesla_email=' U1@example.com ' WHERE id='u1';
      INSERT INTO "LegacyCutoff" DEFAULT VALUES;
      INSERT INTO "LegacyCutoffAccount"(account_id,credential_generation,activated_at) VALUES ('u1',0,now()-interval '1 minute');
      INSERT INTO "LegacyCutoffSystem"(energy_system_id,account_id,utility_service_id)
      SELECT id,'u1',utility_service_id FROM "Site" WHERE id='s1'`);
    const read = async () => (await db.query(RETIRED_ACCOUNTS_SQL)).rows;
    expect(await read()).toEqual([{ account_id: 'u1', address: 'u1@example.com', exclusion: null }]);

    const changes: [string, string][] = [
      [`UPDATE "User" SET is_active=false WHERE id='u1'`, 'left'],
      [`UPDATE "User" SET tesla_disconnected_at=now() WHERE id='u1'`, 'left'],
      [`INSERT INTO "HomeMembershipRemoval"(home_id,account_id) SELECT id,'u1' FROM "Home" LIMIT 1`, 'left'],
      [`UPDATE "User" SET auth_status='active' WHERE id='u1'`, 'returned'],
      [`UPDATE "User" SET auth_restored_at=now() WHERE id='u1'`, 'returned'],
      [`UPDATE "User" SET email='new@example.com', email_verified_at=now() WHERE id='u1'`, 'returned'],
      [`UPDATE "User" SET email='u1@Example.com', email_verified_at=now() WHERE id='u2'`, 'returned'],
      [`INSERT INTO "HomeMembership"(home_id,account_id,role,basis,confirmed_by_account_id) SELECT id,'u1','member','explicit','u2' FROM "Home" LIMIT 1`, 'returned'],
      [`INSERT INTO "Site"(id,user_id,tesla_hardware_id) VALUES ('fresh','u2','s1')`, 'returned'],
    ];
    const client = await db.connect();
    try {
      for (const [change, exclusion] of changes) {
        await client.query('BEGIN');
        await client.query(change);
        expect([change, (await client.query(RETIRED_ACCOUNTS_SQL)).rows]).toEqual([change, [expect.objectContaining({ exclusion })]]);
        await client.query('ROLLBACK');
      }
    } finally {
      await client.query('ROLLBACK');
      client.release();
    }

    // The real setup path clears the retired row's hardware id, even for an account with another address.
    await db.query(`UPDATE "User" SET auth_status='active', tesla_credential_generation=1 WHERE id='u2'`);
    expect(await new SiteMembershipJoinRepo().commitDecision({ userId: 'u2', teslaId: 'another-alias', hardwareId: 's1',
      info: { id: 's1', installation_date: '2025-01-01' } as EnergySiteInfo, observedMembers: [], verifiedSiteId: null,
      fetchedAt: new Date() })).toMatchObject({ kind: 'fresh' });
    expect((await db.query(`SELECT tesla_hardware_id FROM "Site" WHERE id='s1'`)).rows).toEqual([{ tesla_hardware_id: null }]);
    expect(await read()).toEqual([expect.objectContaining({ exclusion: 'returned' })]);

    await db.query(`DELETE FROM "LegacyCutoffAccount"`);
    expect(await read()).toEqual([]);
  });

  // The steps in emails/legacy-*.md, in order. Only Tesla is simulated.
  it.each(['', 'compat', 'home'])('brings a retired account back through the email code and Tesla (Home reads: %s)', async homeReads => {
    const db = local.database;
    const users = new UserRepo();
    vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
    vi.stubEnv('ACCOUNTS_SIGN_IN', 'on');
    vi.stubEnv('HOME_MEMBERSHIP_READS', homeReads);
    try {
      await db.query(`UPDATE "User" SET auth_status='revoked', tesla_email='owner@example.com', tesla_subject='u1' WHERE id='u1';
        DELETE FROM "SiteMember"; DELETE FROM "HomeMembership"; DELETE FROM "Site";
        INSERT INTO "Site"(id,name,tesla_hardware_id,legacy_retired_at) VALUES ('1001','Old home','powerwall',now());
        INSERT INTO "LegacyCutoff" DEFAULT VALUES;
        INSERT INTO "LegacyCutoffAccount"(account_id,credential_generation,activated_at) VALUES ('u1',0,now()-interval '1 minute');
        INSERT INTO "LegacyCutoffSystem"(energy_system_id,account_id,utility_service_id)
        SELECT id,'u1',utility_service_id FROM "Site" WHERE id='1001'`);
      const recipient = async () => (await db.query(RETIRED_ACCOUNTS_SQL)).rows[0];
      expect(await recipient()).toEqual({ account_id: 'u1', address: 'owner@example.com', exclusion: null });

      // 1. The emailed code signs in to the old account, which then has to reconnect Tesla.
      expect(await accountForConfirmedEmail((await recipient()).address)).toEqual({ userId: 'u1', match: 'tesla_email' });
      const gate = await users.getGateState('u1');
      expect(gate).toMatchObject({ email_verified: true, has_tesla_subject: true });
      expect(requiresTeslaReconnect(gate!)).toBe(true);
      expect(await new SiteRepo().getSiteSummariesForUser('u1')).toEqual([]);
      const signedIn = (await getConnectAccountSummary('u1'))!;

      // 2. Tesla lists the same Powerwall under the same id.
      const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
      const tesla = {
        getBaseUrl: () => 'https://fleet-api.prd.na.vn.cloud.tesla.com',
        resolveRegion: async () => {},
        getUserInfo: async () => ({ email: 'owner@example.com' }),
        getProducts: async () => [{ energy_site_id: 1001, resource_type: 'battery' }],
        getEnergySiteInfo: async () => ({ id: 'powerwall', site_name: 'New home', installation_date: '2025-01-01' }),
      } as unknown as TeslaClient;
      const importer = { ensureSite: vi.fn() };
      const service = new SiteMembershipService(tesla, importer);
      daily.sync.mockImplementation((...args: Parameters<typeof service.syncLogin>) => service.syncLogin(...args));
      const result = await new TeslaAuthService({
        teslaClientCreator: () => tesla,
        importerCreator: () => importer,
        tokenExchange: async () => ({ id_token: 'id', access_token: 'access', refresh_token: 'refresh', expires_in: 3600 }),
        verifyIdToken: async () => ({ nonce: 'nonce', sub: 'u1', email: 'owner@example.com' }),
      }).handleTeslaCallback({ code: 'code', state: 'state', savedState: 'state', savedNonce: 'nonce',
        callbackUrl: 'http://localhost/cb', teslaApp: 'tesla:gridsquirrel', createAccount: signedIn.isEmpty });
      expect(result).toMatchObject({ status: 'success', userId: 'u1', siteIds: [expect.stringMatching(/^setup-/)] });
      if (result.status !== 'success') throw new Error('Expected a completed Tesla sign-in');
      expect(decideProviderConnect(signedIn, (await getConnectAccountSummary(result.userId))!)).toEqual({ kind: 'same' });

      // 3. They have a new working home, the old one stays retired, and no notice goes out any more.
      const [siteId] = result.siteIds;
      expect(importer.ensureSite).toHaveBeenCalledExactlyOnceWith(siteId, undefined, '1001');
      expect(requiresTeslaReconnect((await users.getGateState('u1'))!)).toBe(false);
      expect(await new SiteRepo().getSiteSummariesForUser('u1')).toEqual([expect.objectContaining({ id: siteId, name: 'New home' })]);
      expect(await users.getTokensForSiteMember(siteId, 'u1', true)).toBeTruthy();
      expect((await db.query(`SELECT legacy_retired_at IS NOT NULL AS retired FROM "Site" WHERE id='1001'`)).rows).toEqual([{ retired: true }]);
      expect(await recipient()).toMatchObject({ exclusion: 'returned' });
    } finally {
      daily.sync.mockReset();
      vi.unstubAllEnvs();
    }
  });

  it.each([
    ['u1', 's1', false], ['u1', 'replacement', false], ['u2', 's1', false], ['u2', 's1', true],
  ] as const)('isolates fresh setup for %s with Tesla alias %s (second returning account: %s)', async (userId, teslaId, alsoReturning) => {
    const db = local.database;
    const joins = new SiteMembershipJoinRepo();
    await db.query(`DELETE FROM "SiteMember" WHERE site_id='s1';
      UPDATE "Site" SET user_id=NULL, legacy_retired_at=now() WHERE id='s1';
      UPDATE "Site" SET tesla_hardware_id='unrelated' WHERE id='s2';
      INSERT INTO "LegacyCutoff" DEFAULT VALUES;
      INSERT INTO "LegacyCutoffAccount"(account_id,credential_generation,activated_at) VALUES ('u1',0,now()-interval '1 minute')`);
    await db.query(`INSERT INTO "LegacyCutoffSystem"(energy_system_id,account_id,utility_service_id)
      SELECT id,'u1',utility_service_id FROM "Site" WHERE id='s1'`);
    if (alsoReturning) await db.query(`INSERT INTO "LegacyCutoffAccount"(account_id,credential_generation,activated_at)
      VALUES ('u2',0,now()-interval '1 minute')`);
    const decision = { userId, teslaId, info: { id: 'hardware-1', installation_date: '2025-01-01' } as EnergySiteInfo,
      hardwareId: 'hardware-1', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() };
    if (userId === 'u1') expect(await joins.commitDecision(decision)).toEqual({ kind: 'blocked' });
    await db.query(`UPDATE "User" SET auth_status='active', tesla_credential_generation=1 WHERE id=$1`, [userId]);
    if (userId === 'u1') expect(await joins.commitDecision({ ...decision, fetchedAt: new Date(0) })).toEqual({ kind: 'blocked' });
    const fresh = await joins.commitDecision(decision);
    if (fresh.kind !== 'fresh') throw new Error('Expected fresh setup');
    expect(fresh.siteId).toMatch(/^setup-/);
    const notices = new SiteRepo();
    expect(await notices.isReturningSetup(fresh.siteId, 'u1')).toBe(false);
    expect(await notices.isReturningSetup(fresh.siteId, 'u2')).toBe(alsoReturning);
    expect(await notices.isReturningSetup('s1', 'u1')).toBe(false);
    expect(await joins.commitDecision(decision)).toEqual({ kind: 'mapped', siteId: fresh.siteId });
    const state = await db.query(`SELECT c.resource_id, h.role, h.basis, s.fresh_history_start IS NOT NULL AS bounded,
        s.id <> old.id AS distinct_archive, u.home_id <> previous.home_id AS distinct_home,
        s.utility_service_id <> old.utility_service_id AS separate, old.json AS retained
      FROM "Site" s JOIN "SystemConnection" c ON c.energy_system_id=s.id
      JOIN "UtilityService" u ON u.id=s.utility_service_id
      JOIN "HomeMembership" h ON h.home_id=u.home_id CROSS JOIN "Site" old
      JOIN "UtilityService" previous ON previous.id=old.utility_service_id
      WHERE old.id='s1' AND s.id=$1`, [fresh.siteId]);
    expect(state.rows).toEqual([{ resource_id: teslaId, role: 'admin', basis: 'explicit',
      bounded: userId !== 'u1', distinct_archive: true, distinct_home: true, separate: true, retained: { id: 'hardware-1' } }]);
    const archive = db.query(`INSERT INTO "EnergyDayArchive" (site_id, day_start, day_end, first_timestamp)
      VALUES ($1, '2025-02-01Z', '2025-02-02Z', '2025-02-01Z')`, [fresh.siteId]);
    if (userId === 'u1') {
      expect((await archive).rowCount).toBe(1);
      expect((await db.query('SELECT history_backfill_from FROM "Site" WHERE id=$1', [fresh.siteId]))
        .rows[0].history_backfill_from).toBeNull();
      await expect(db.query(`INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id)
        VALUES ('s1','u1','old-alias')`)).rejects.toMatchObject({ code: 'GS012' });
    } else {
      await expect(archive).rejects.toMatchObject({ code: 'GS014' });
    }
  });

  it('rejoins a retained site row whose last member was removed, instead of colliding on its id', async () => {
    const joins = new SiteMembershipJoinRepo();
    await local.database.query(`INSERT INTO "Site" (id, json, tesla_hardware_id) VALUES ('retained-id', '{}', 'hw-retained')`);
    const info = { id: 'hw-retained', site_name: 'Home' } as EnergySiteInfo;
    const result = await joins.commitDecision({ userId: 'u1', teslaId: 'retained-id', info,
      hardwareId: 'hw-retained', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() });
    expect(result).toEqual({ kind: 'joined', siteId: 'retained-id' });
    const row = (await local.database.query(`SELECT s.user_id, s.tesla_connection_user_id, m.tesla_energy_site_id
      FROM "Site" s JOIN "SiteMember" m ON m.site_id = s.id WHERE s.id = 'retained-id'`)).rows[0];
    expect(row).toEqual({ user_id: 'u1', tesla_connection_user_id: 'u1', tesla_energy_site_id: 'retained-id' });
    await local.database.query(`INSERT INTO "Site" (id, json, tesla_hardware_id) VALUES ('other-hw-id', '{}', 'hw-a')`);
    await expect(joins.commitDecision({ userId: 'u2', teslaId: 'other-hw-id', info: { id: 'hw-b' } as EnergySiteInfo,
      hardwareId: 'hw-b', observedMembers: [], verifiedSiteId: null, fetchedAt: new Date() })).rejects.toThrow(/different Powerwall/);
  });

  it('does not let an older product list overwrite a newer re-invite mapping', async () => {
    const joins = new SiteMembershipJoinRepo();
    await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u3', 'r3')`);
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
      VALUES ('s1', 'u3', 'new-invite-id', now())`);
    const info = { id: 'hardware-1', site_name: 'Home' } as EnergySiteInfo;
    const observed = await joins.membersForHardware('hardware-1');
    await joins.commitDecision({ userId: 'u3', teslaId: 'old-invite-id', info, hardwareId: 'hardware-1',
      observedMembers: observed, verifiedSiteId: null, fetchedAt: new Date(Date.now() - 3_600_000) });
    const row = (await local.database.query(`SELECT tesla_energy_site_id, last_seen_in_tesla_at > now() - interval '1 minute' AS fresh
      FROM "SiteMember" WHERE site_id = 's1' AND user_id = 'u3'`)).rows[0];
    expect(row).toEqual({ tesla_energy_site_id: 'new-invite-id', fresh: true });
  });

  describe('daily membership reconciliation', () => {
    const farFuture = () => Date.now() + 10 * 60_000;
    beforeEach(() => {
      process.env.SITE_MEMBERSHIP_ENABLED = 'true';
      daily.client.mockReset(); daily.sync.mockReset();
      daily.client.mockResolvedValue({ getProducts: vi.fn().mockResolvedValue([]) });
      daily.sync.mockResolvedValue([]);
    });
    afterAll(() => { delete process.env.SITE_MEMBERSHIP_ENABLED; });
    const synced = () => daily.sync.mock.calls.map(call => call[0] as string);

    it('checks shared accounts every two hours and single-home accounts daily in Preview', async () => {
      await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('u3','r3');
        INSERT INTO "SiteMember" (site_id,user_id,tesla_energy_site_id) VALUES ('s1','u3','alias');
        UPDATE "User" SET memberships_checked_at = now()`);
      await reconcileDueMemberships(farFuture(), 'preview');
      expect(synced()).toEqual([]);
      await local.database.query(`UPDATE "User" SET memberships_checked_at = now() - interval '2 hours' WHERE id IN ('u1','u3')`);
      await reconcileDueMemberships(farFuture(), 'preview');
      expect(synced().sort()).toEqual(['u1','u3']);
      daily.sync.mockClear();
      await local.database.query(`UPDATE "User" SET memberships_checked_at = now() - interval '24 hours' WHERE id='u2'`);
      await reconcileDueMemberships(farFuture(), 'preview');
      expect(synced().sort()).toEqual(['u1','u2','u3']);
      daily.sync.mockClear();
      await reconcileDueMemberships(farFuture());
      expect(synced()).toEqual(['u2']);
    });

    it('skips accounts whose Tesla grant is definitively unusable instead of letting them fill the batch', async () => {
      await local.database.query(`INSERT INTO "User" (id, refresh_token, auth_status)
        SELECT 'dead' || n, NULL, 'active' FROM generate_series(1, 55) n`);
      await local.database.query(`INSERT INTO "User" (id, refresh_token, auth_status) VALUES ('revoked1', 'r', 'revoked')`);
      await local.database.query(`INSERT INTO "User" (id, refresh_token, tesla_refresh_state) VALUES ('stuck1', 'r', 'reconnect_required')`);
      await reconcileDueMemberships(farFuture());
      expect(synced().sort()).toEqual(['u1', 'u2']);
    });

    it('does not let dead memberships that cannot be removed monopolize the cleanup batch', async () => {
      await local.database.query(`INSERT INTO "User" (id, refresh_token, auth_lost_at)
        SELECT 'dead' || n, NULL, now() - interval '30 days' FROM generate_series(1, 55) n`);
      await local.database.query(`INSERT INTO "Site" (id, user_id) SELECT 'dsite' || n, 'dead' || n FROM generate_series(1, 55) n`);
      await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at)
        SELECT 'dsite' || n, 'dead' || n, 'dsite' || n, now() - interval '20 days' FROM generate_series(1, 55) n`);
      await local.database.query(`UPDATE "User" SET auth_status = 'revoked', auth_lost_at = now() - interval '30 days' WHERE id = 'u1'`);
      await local.database.query(`DELETE FROM "SiteMember" WHERE site_id = 's1'`);
      await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id, last_seen_in_tesla_at) VALUES
        ('s1', 'u1', 's1', now() - interval '15 days'), ('s1', 'u2', 'invited-id', now())`);
      const result = await reconcileDueMemberships(farFuture());
      expect(result.deadRemoved).toBe(1);
      expect((await local.database.query(`SELECT count(*)::int AS n FROM "SiteMember" WHERE site_id = 's1' AND user_id = 'u1'`)).rows[0].n).toBe(0);
    });

    it('removes a dead member across shared hardware and purges 30-day orphaned sites', async () => {
      await local.database.query(`UPDATE "User" SET auth_status = 'revoked', auth_lost_at = now() - interval '30 days' WHERE id = 'u1'`);
      await local.database.query(`UPDATE "SiteMember" SET last_seen_in_tesla_at = now() - interval '20 days' WHERE site_id = 's1' AND user_id = 'u1'`);
      await local.database.query(`INSERT INTO "Site" (id, orphaned_at) VALUES ('expired-orphan', now() - interval '31 days')`);
      const result = await reconcileDueMemberships(farFuture());
      expect(result.deadRemoved).toBe(1);
      expect(result.orphanedPurged).toBe(1);
      expect((await local.database.query(`SELECT id FROM "Site" WHERE id = 'expired-orphan'`)).rows).toHaveLength(0);
    });

    it('rotates failing accounts to the back so later accounts still get checked', async () => {
      await local.database.query(`INSERT INTO "User" (id, refresh_token)
        SELECT 'f' || lpad(n::text, 3, '0'), 'r' FROM generate_series(1, 50) n`);
      await local.database.query(`INSERT INTO "User" (id, refresh_token) VALUES ('z-healthy', 'r')`);
      await local.database.query(`UPDATE "User" SET refresh_token = NULL WHERE id IN ('u1', 'u2')`);
      daily.client.mockImplementation(async (id: string) => {
        if (id.startsWith('f')) throw new Error('Tesla rejected the grant');
        return { getProducts: vi.fn().mockResolvedValue([]) };
      });
      await reconcileDueMemberships(farFuture());
      expect(synced()).toEqual([]);
      await reconcileDueMemberships(farFuture());
      expect(synced()).toEqual(['z-healthy']);
    });
  });

  it('keeps a fallback start visible to deletion and competing starts while learning hardware', async () => {
    const db = local.database;
    const { lockBatterySaverSites, ActiveBatterySaverError } = await import('./battery-saver-guard');
    await db.query(`UPDATE "Site" SET tesla_hardware_id=NULL WHERE id='s1'`);
    const key = await repo.getStartClaimKey('s1');
    const owner = randomUUID();
    expect(await repo.claimStart(key, owner)).toBe(true);
    const deletion = await db.connect();
    try {
      const learn = () => new SiteMembershipJoinRepo().recordMissingHardware('s1', 'u1', 's1', 'learned');
      const blocked = await learn().then(() => false, error => error.code === '40001');
      await deletion.query('BEGIN');
      const guarded = await lockBatterySaverSites(deletion, 'u1', ['s1']).then(() => false,
        error => error instanceof ActiveBatterySaverError);
      await deletion.query('ROLLBACK');
      expect(guarded).toBe(true);
      expect(blocked).toBe(true);
      expect(await repo.claimStart(await repo.getStartClaimKey('s1'), randomUUID())).toBe(false);
      await repo.releaseStart(key, owner);
      await learn();
      expect((await repo.getStartClaimKey('s1')) === 'learned').toBe(true);
      expect(await repo.claimStart(key, randomUUID())).toBe(false);
    } finally {
      await deletion.query('ROLLBACK');
      deletion.release();
    }
  });

  it('uses hardware first reported by preflight to detect another member’s hold', async () => {
    await local.database.query(`UPDATE "Site" SET tesla_hardware_id=NULL WHERE id='s1'`);
    await repo.createHold({ siteId: 's2', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
    const { parkBattery } = await import('./battery-hold-service');
    const write = vi.fn(async () => { throw new Error('Unexpected reserve command'); });
    const client = {
      getLiveStatus: async () => ({ percentage_charged: 99, load_power: 450 }),
      getEnergySiteInfo: async () => ({ id: 'hardware-1', backup_reserve_percent: 100 }),
      setBackupReserve: write,
    };
    const result = await parkBattery({ siteId: 's1', userId: 'u1', repo, client: client as never });
    expect(write.mock.calls.length).toBe(0);
    expect(result.status).toBe('error');
    expect(await repo.getStartClaimKey('s1') === 'hardware-1').toBe(true);
  });

  it('rechecks holds discovered on another member’s home between start and dispatch', async () => {
    await local.database.query(`UPDATE "Site" SET tesla_hardware_id=NULL WHERE id='s1'`);
    await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000) });
    const owner = randomUUID();
    expect(await repo.claimStart('hardware-1', owner)).toBe(true);
    expect(await repo.getActiveHoldForClaim('hardware-1') === null).toBe(true);
    await new SiteMembershipJoinRepo().recordMissingHardware('s1', 'u1', 's1', 'hardware-1');
    expect(await repo.renewStart('hardware-1', owner)).toBe(false);
  });

  it('lets only one worker claim hardware shared by duplicate rows', async () => {
    expect(await repo.getStartClaimKey('s1')).toBe('hardware-1');
    expect(await repo.getStartClaimKey('s2')).toBe('hardware-1');
    const owners = Array.from({ length: 8 }, () => randomUUID());
    const wins = await Promise.all(owners.map(owner => repo.claimStart('hardware-1', owner)));
    expect(wins.filter(Boolean)).toHaveLength(1);
    const winner = owners[wins.findIndex(Boolean)];
    const next = randomUUID();
    await local.database.query(`UPDATE "BatteryHoldStartClaim" SET expires_at=now()-interval '1 second'`);
    expect(await repo.claimStart('hardware-1', next)).toBe(true);
    await repo.releaseStart('hardware-1', winner);
    expect(await repo.claimStart('hardware-1', randomUUID())).toBe(false);
    await repo.releaseStart('hardware-1', next);
  });

  it('pauses only new accounts, preserves returning Tesla users and audits independent changes', async () => {
    const migration = await readFile('db-migrations/20261218184759_emergency_controls.sql', 'utf8');
    await local.database.query(migration);
    const initial = (await readControls()).state.revision;
    try {
      expect(await changeControl('registration_paused', true, initial, 'operator')).toBe(true);
      expect(await changeControl('tariff_paused', true, initial, 'stale')).toBe(false);
      await local.database.query(migration);
      expect(await isPaused('registration_paused')).toBe(true);
      expect(await isPaused('tariff_paused')).toBe(false);
      await expect(local.database.query(`INSERT INTO "User"(id) VALUES ('new')`)).rejects.toMatchObject({ code: 'GS001' });
      await local.database.query(`INSERT INTO "User"(id) VALUES ('u1') ON CONFLICT (id) DO UPDATE SET is_active=true`);
      expect(await changeControl('ai_paused', true, initial + 1, 'operator')).toBe(true);
      expect(await isPaused('ai_paused')).toBe(true);
      expect(await isPaused('billing_paused')).toBe(false);
      expect((await readControls()).history).toMatchObject([
        { control: 'ai_paused', actor: 'operator', paused: true },
        { control: 'registration_paused', actor: 'operator', paused: true },
      ]);
      await local.database.query('UPDATE "BatterySaverControl" SET starts_paused=true');
      expect((await readControls()).history[0].actor).toMatch(/^sql:/);
      expect(await repo.startsAllowed()).toBe(false);
    } finally {
      await local.database.query('UPDATE "BatterySaverControl" SET starts_paused=false, registration_paused=false, ai_paused=false');
    }
    await local.database.query(`INSERT INTO "User"(id) VALUES ('new')`);
  });

  it('enforces a live pause at renewal, survives migration replay and fails closed without a row', async () => {
    const owner = randomUUID();
    expect(await repo.startsAllowed()).toBe(true);
    expect(await repo.claimStart('hardware-1', owner)).toBe(true);
    try {
      await local.database.query('UPDATE "BatterySaverControl" SET starts_paused = true');
      await local.database.query(await readFile('db-migrations/20261218144822_battery_saver_start_control.sql', 'utf8'));
      expect(await repo.startsAllowed()).toBe(false);
      expect(await repo.renewStart('hardware-1', owner)).toBe(false);
      await local.database.query('DELETE FROM "BatterySaverControl"');
      expect(await repo.startsAllowed()).toBe(false);
      expect(await repo.renewStart('hardware-1', owner)).toBe(false);
    } finally {
      await local.database.query('INSERT INTO "BatterySaverControl" (starts_paused) VALUES (false) ON CONFLICT (singleton) DO UPDATE SET starts_paused = false');
    }
    expect(await repo.renewStart('hardware-1', owner)).toBe(true);
  });

  it('renews a start lease only for its live owner, never reviving an expired one', async () => {
    const owner = randomUUID(); const other = randomUUID();
    expect(await repo.claimStart('hardware-1', owner)).toBe(true);
    await local.database.query(`UPDATE "BatteryHoldStartClaim" SET expires_at=now()+interval '5 seconds'`);
    expect(await repo.renewStart('hardware-1', other)).toBe(false);
    expect(await repo.renewStart('hardware-1', owner)).toBe(true);
    const { rows } = await local.database.query(`SELECT expires_at > now() + interval '60 seconds' AS extended FROM "BatteryHoldStartClaim"`);
    expect(rows[0].extended).toBe(true);
    await local.database.query(`UPDATE "BatteryHoldStartClaim" SET expires_at=now()-interval '1 second'`);
    expect(await repo.renewStart('hardware-1', owner)).toBe(false);
    await repo.releaseStart('hardware-1', owner);
  });
  it('finds an active hold on another row and retires it only when no usable member remains', async () => {
    const hold = await repo.createHold({ siteId: 's2', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() - 60_000) });
    expect((await repo.getActiveHoldForClaim('hardware-1'))?.id).toBe(hold.id);
    expect(await repo.retireUnrestorableHold(hold.id)).toBe(false);
    await local.database.query(`UPDATE "User" SET auth_status='revoked' WHERE id='u2'`);
    expect(await repo.retireUnrestorableHold(hold.id)).toBe(true);
    expect((await repo.getActiveHoldForClaim('hardware-1'))).toBeNull();
    const row = (await local.database.query(`SELECT status, restore_reason FROM "BatteryHold" WHERE id=$1`, [hold.id])).rows[0];
    expect(row).toEqual({ status: 'cancelled', restore_reason: 'no_usable_members' });
  });

  it('stores the starter and command-permission state on their member row', async () => {
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000),
      startedByUserId: 'u1' });
    expect(hold.started_by_user_id).toBe('u1');
    await repo.markCommandsDenied('s1', 'u1');
    expect((await local.database.query(`SELECT commands_denied_at FROM "SiteMember" WHERE site_id='s1'`)).rows[0].commands_denied_at).toBeInstanceOf(Date);
    await repo.clearCommandsDenied('s1', 'u1');
    expect((await local.database.query(`SELECT commands_denied_at FROM "SiteMember" WHERE site_id='s1'`)).rows[0].commands_denied_at).toBeNull();
  });

  it.each([true, false])('keeps an overdue restore tied to the original home across a re-invite (hardware known %s)', async known => {
    const { SiteMembershipService } = await vi.importActual<typeof import('./site-membership-service')>('./site-membership-service');
    await local.database.query(`UPDATE "Site" SET tesla_hardware_id='unrelated' WHERE id='s2'`);
    const users = new UserRepo();
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() - 12 * 60_000), startedByUserId: 'u1' });
    const service = new SiteMembershipService({
      getEnergySiteInfo: async () => ({ id: known ? 'hardware-1' : '' }) as EnergySiteInfo,
    }, { ensureSite: async () => undefined });
    await service.syncLogin('u1', [{ energy_site_id: 47 } as FleetProduct], new Date(Date.now() + 1000));

    expect(await repo.getRestoreCandidates(hold.id)).toEqual(['u1']);
    const grant = await users.getTokensForSiteMember('s1', 'u1');
    expect(grant?.tesla_energy_site_id).toBe(known ? '47' : 's1');
    if (!known) expect(await users.getTokensForSiteMember('s1', 'u1', true)).toBeNull();
    expect(await repo.retireUnrestorableHold(hold.id)).toBe(false);
    expect((await repo.getActiveHoldForClaim('hardware-1'))?.id).toBe(hold.id);
    const owner = randomUUID();
    expect(await repo.claimHold(hold.id, owner)).toBe(true);
    await local.database.query(`UPDATE "User" SET access_token='test-access' WHERE id='u1'`);
    const send = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('response lost'));
    try {
      const result = await restoreBattery({ client: null, repo, siteId: 's1', reason: 'safety_timeout',
        expectedHoldId: hold.id, leaseOwner: owner });
      expect(result.status).toBe('error');
      expect(send).toHaveBeenCalledTimes(1);
      const [url, options] = send.mock.calls[0];
      expect(new URL(String(url)).pathname).toBe(`/api/1/energy_sites/${known ? '47' : 's1'}/backup`);
      expect(options?.body).toBe(JSON.stringify({ backup_reserve_percent: 20 }));
    } finally {
      send.mockRestore();
    }
    // Age only an actual unresolved attempt and the scheduled reserve check.
    await local.database.query(`UPDATE "BatteryHold" SET restore_attempted_at=restore_attempted_at-interval '12 minutes',
      verify_due_at=verify_due_at-interval '30 minutes' WHERE id=$1`, [hold.id]);
    expect(await repo.restoreHealth()).toMatchObject({ expired: 1, uncertain: 1, verificationLate: 1 });
  });

  it('orders usable restore grants, moving recently denied members to the end', async () => {
    await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('s1', 'u2', 'invited-id')`);
    const hold = await repo.createHold({ siteId: 's1', originalReserve: 20, targetReserve: 100,
      parkedSoc: 80, baselineLoadW: 500, safetyExpiresAt: new Date(Date.now() + 60_000),
      startedByUserId: 'u2' });
    expect(await repo.getRestoreCandidates(hold.id)).toEqual(['u2', 'u1']);
    expect(await repo.getRestoreCandidates(hold.id, 'u1')).toEqual(['u1', 'u2']);
    await local.database.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='u2'`);
    expect(await repo.getRestoreCandidates(hold.id, 'u2')).toEqual(['u1', 'u2']);
    await local.database.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE user_id='u2'`);
    await repo.markCommandsDenied('s1', 'u2');
    expect(await repo.getRestoreCandidates(hold.id)).toEqual(['u1', 'u2']);
    await local.database.query(`UPDATE "User" SET auth_status='revoked' WHERE id='u1'`);
    expect(await repo.getRestoreCandidates(hold.id)).toEqual(['u2']);
  });

  describe('merging an empty duplicate site into the real one', () => {
    const members = async (siteId: string) => (await local.database.query(
      `SELECT user_id, tesla_energy_site_id FROM "SiteMember" WHERE site_id=$1 ORDER BY user_id`, [siteId])).rows;
    const siteExists = async (id: string) => (await local.database.query(`SELECT 1 FROM "Site" WHERE id=$1`, [id])).rowCount === 1;

    it('dry run reports the move and writes nothing', async () => {
      const result = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: false });
      expect(result).toEqual({ applied: false, blockers: [], movedMembers: [{ userId: 'u2', teslaEnergySiteId: 's2' }], droppedDays: 0 });
      expect(await siteExists('s2')).toBe(true);
      expect(await members('s1')).toEqual([{ user_id: 'u1', tesla_energy_site_id: 's1' }]);
    });

    it('moves the member with their own Tesla ID, deletes the duplicate and leaves the connection alone', async () => {
      const result = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: true });
      expect(result.applied).toBe(true);
      expect(await siteExists('s2')).toBe(false);
      expect(await members('s1')).toEqual([
        { user_id: 'u1', tesla_energy_site_id: 's1' }, { user_id: 'u2', tesla_energy_site_id: 's2' }]);
      expect((await local.database.query(`SELECT tesla_connection_user_id FROM "Site" WHERE id='s1'`)).rows[0].tesla_connection_user_id).toBe('u1');
      expect(await new SiteRepo().getSiteIdsForTeslaIds(['s2'])).toEqual(['s1']);
    });

    it('releases the start claim afterwards and refuses a rerun cleanly', async () => {
      await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: true });
      expect(await repo.claimStart('hardware-1', randomUUID())).toBe(true);
      await local.database.query(`DELETE FROM "BatteryHoldStartClaim"`);
      const rerun = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: true });
      expect(rerun).toEqual({ applied: false, blockers: ['secondary-not-found'], movedMembers: [], droppedDays: 0 });
    });

    it.each([
      ['archived days', `INSERT INTO "EnergyDayArchive" (site_id) VALUES ('s2')`, 'secondary-has-archived-days'],
      ['summaries', `INSERT INTO "EnergyDaySummary" (site_id) VALUES ('s2')`, 'secondary-has-summaries'],
      ['TRMNL devices', `INSERT INTO "TrmnlInstallation" (site_id) VALUES ('s2')`, 'secondary-has-trmnl-installations'],
      ['a different timezone', `UPDATE "Site" SET timezone='America/Chicago' WHERE id='s2'`, 'timezones-differ'],
      ['different hardware', `UPDATE "Site" SET tesla_hardware_id='hardware-2' WHERE id='s2'`, 'hardware-differs'],
      ['a missing hardware ID', `UPDATE "Site" SET tesla_hardware_id=NULL WHERE id IN ('s1','s2')`, 'hardware-differs'],
      ['the same person already on the primary', `INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ('s1','u2','other-id')`, 'member-already-on-primary'],
      ['an active hold on the secondary', `INSERT INTO "BatteryHold" (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at) VALUES ('s2',20,100,80,500,now()+interval '1 hour')`, 'active-hold'],
      ['an active hold on the primary', `INSERT INTO "BatteryHold" (site_id, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at) VALUES ('s1',20,100,80,500,now()+interval '1 hour')`, 'active-hold'],
      ['a start in progress', `INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at) VALUES ('hardware-1','${randomUUID()}', now()+interval '1 minute')`, 'start-claim-held'],
    ])('refuses and writes nothing with %s', async (_label, setup, blocker) => {
      await local.database.query(setup);
      const dry = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: false });
      expect(dry.blockers).toContain(blocker);
      const result = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: true });
      expect(result.applied).toBe(false);
      expect(result.blockers).toContain(blocker);
      expect(await siteExists('s2')).toBe(true);
      expect((await members('s2')).length).toBe(1);
    });

    describe('dropping the duplicate\'s days that the real site already covers', () => {
      const merge = (apply: boolean) => mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply, dropSecondaryDays: true });
      const day = (site: string, start: string, samples: number, status: string | null = 'complete') => local.database.query(
        `INSERT INTO "EnergyDayArchive" (site_id, day_start, sample_count, status) VALUES ($1, $2, $3, $4) RETURNING id`,
        [site, start, samples, status]);
      const archiveCount = async (site: string) => Number((await local.database.query(
        `SELECT count(*) AS n FROM "EnergyDayArchive" WHERE site_id=$1`, [site])).rows[0].n);

      beforeEach(async () => {
        await day('s1', '2026-10-01', 288);
        await day('s1', '2026-10-02', 288);
        const first = (await day('s2', '2026-10-01', 288)).rows[0].id;
        await day('s2', '2026-10-02', 288);
        await local.database.query(`INSERT INTO "EnergyDaySummary" (site_id, archive_id) VALUES ('s2', $1)`, [first]);
      });

      it('dry run reports how many days it would drop and writes nothing', async () => {
        const result = await merge(false);
        expect(result).toMatchObject({ applied: false, blockers: [], droppedDays: 2 });
        expect(await archiveCount('s2')).toBe(2);
        expect(await siteExists('s2')).toBe(true);
      });

      it('drops the duplicate\'s days and summaries, moves the member and deletes the site', async () => {
        const result = await merge(true);
        expect(result).toMatchObject({ applied: true, blockers: [], droppedDays: 2 });
        expect(await siteExists('s2')).toBe(false);
        expect(await archiveCount('s2')).toBe(0);
        expect(await archiveCount('s1')).toBe(2);
        expect((await members('s1')).map(m => m.user_id)).toEqual(['u1', 'u2']);
      });

      it('tolerates a more complete day that is still open, since the primary refetches it', async () => {
        await local.database.query(`UPDATE "EnergyDayArchive" SET sample_count=300, status='open' WHERE site_id='s2' AND day_start='2026-10-02'`);
        expect(await merge(true)).toMatchObject({ applied: true, droppedDays: 2 });
      });

      it.each([
        ['a day the primary lacks', async () => { await day('s2', '2026-10-03', 288); }, 'secondary-has-days-not-on-primary'],
        ['a more complete closed day', async () => {
          await local.database.query(`UPDATE "EnergyDayArchive" SET sample_count=100, status='gapped' WHERE site_id='s1' AND day_start='2026-10-02'`);
        }, 'secondary-has-better-days'],
        ['TRMNL devices', async () => { await local.database.query(`INSERT INTO "TrmnlInstallation" (site_id) VALUES ('s2')`); }, 'secondary-has-trmnl-installations'],
      ])('refuses and drops nothing with %s', async (_label, setup, blocker) => {
        await setup();
        const before = await archiveCount('s2');
        for (const apply of [false, true]) {
          const result = await merge(apply);
          expect(result.applied).toBe(false);
          expect(result.blockers).toContain(blocker);
        }
        expect(await archiveCount('s2')).toBe(before);
        expect(await siteExists('s2')).toBe(true);
      });

      it('still refuses archived days without the flag', async () => {
        const result = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's2', apply: true });
        expect(result.blockers).toContain('secondary-has-archived-days');
        expect(await archiveCount('s2')).toBe(2);
      });
    });

    it('refuses to merge a site into itself', async () => {
      const result = await mergeEmptyDuplicateSite({ primaryId: 's1', secondaryId: 's1', apply: true });
      expect(result).toEqual({ applied: false, blockers: ['same-site'], movedMembers: [], droppedDays: 0 });
      expect(await siteExists('s1')).toBe(true);
    });
  });

  describe('Home admin claim concurrency and retention', () => {
    const waitForAnyLockWaiter = async () => {
      for (let i = 0; i < 100; i++) {
        const { rows } = await local.database.query<{ pid: number }>(
          `SELECT pid FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND pid <> pg_backend_pid()`);
        if (rows[0]) return rows[0].pid;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('Expected concurrent backend to wait on a lock');
    };

    const prepareClaimableSite = async (mode: 'self-service' | 'offer') => {
      await local.database.query(`
        UPDATE "User" SET auth_status='active', tesla_refresh_state='ready',
          email='u1@example.invalid', email_verified_at=now(), session_version=1 WHERE id='u1';
        UPDATE "SiteMember" SET last_seen_in_tesla_at=clock_timestamp() WHERE site_id='s1' AND user_id='u1';
        UPDATE "HomeMembership" h SET legacy_claim_candidate=true
          FROM "Site" s JOIN "UtilityService" u ON u.id=s.utility_service_id
          WHERE s.id='s1' AND h.home_id=u.home_id AND h.account_id='u1';
      `);
      if (mode === 'offer') {
        const { rows: [req] } = await local.database.query<{ form_key: string }>(
          `SELECT form_key FROM home_admin_request_status WHERE site_id='s1' AND account_id='u1'`);
        await local.database.query(`
          UPDATE "HomeMembership" h SET admin_offer_id=$1, admin_offer_key=$2,
            admin_offer_until=now()+interval '1 day'
          FROM "Site" s JOIN "UtilityService" u ON u.id=s.utility_service_id
          WHERE s.id='s1' AND h.home_id=u.home_id AND h.account_id='u1'`, [randomUUID(), req.form_key]);
        const { rows: [offer] } = await local.database.query<{ claim_key: string }>(
          `SELECT claim_key FROM home_admin_offer WHERE site_id='s1' AND account_id='u1'`);
        return { fn: 'public.claim_home_admin', key: offer.claim_key };
      }
      const { rows: [ss] } = await local.database.query<{ claim_key: string }>(
        `SELECT claim_key FROM self_service_home_admin WHERE site_id='s1' AND account_id='u1'`);
      return { fn: 'public.accept_home_admin', key: ss.claim_key };
    };

    const roleFor = async (siteId: string, accountId: string) => {
      const { rows } = await local.database.query<{ role: string; basis: string }>(
        `SELECT h.role, h.basis FROM "HomeMembership" h
         JOIN "UtilityService" u ON u.home_id=h.home_id
         JOIN "Site" s ON s.utility_service_id=u.id
         WHERE s.id=$1 AND h.account_id=$2`, [siteId, accountId]);
      return rows[0];
    };

    afterEach(async () => {
      await local.database.query('TRUNCATE "ArchiveErasure"');
      vi.unstubAllEnvs();
    });

    it.each(['self-service', 'offer'] as const)(
      'blocks %s claim behind an uncommitted SiteMember suspension and rejects once committed',
      async mode => {
        const { fn, key } = await prepareClaimableSite(mode);
        const connA = await local.database.connect();
        const connB = await local.database.connect();
        try {
          const { rows: [{ pid: pidB }] } = await connB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
          await connA.query('BEGIN');
          await connA.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE site_id='s1' AND user_id='u1'`);

          const claimPromise = connB.query<{ changed: boolean }>(`SELECT ${fn}('s1','u1',1,$1) AS changed`, [key]);
          expect(await waitForAnyLockWaiter()).toBe(pidB);
          await connA.query('COMMIT');

          const claimResult = await claimPromise;
          expect(claimResult.rows[0].changed).toBe(false);
          expect(await roleFor('s1', 'u1')).toEqual({ role: 'member', basis: 'tesla' });
        } finally {
          await connA.query('ROLLBACK').catch(() => undefined);
          connA.release();
          connB.release();
        }
      },
    );

    it.each(['self-service', 'offer'] as const)(
      'blocks %s claim behind concurrent ArchiveErasure alias learning and sibling-hardware erasure',
      async mode => {
        for (const scenario of ['alias-update', 'sibling-insert'] as const) {
          await local.database.query('TRUNCATE "ArchiveErasure"');
          if (scenario === 'alias-update') {
            await local.database.query(`INSERT INTO "ArchiveErasure" (site_id, key_prefix, objects) VALUES ('other-site', '', '[]')`);
          }
          const { fn, key } = await prepareClaimableSite(mode);
          const connA = await local.database.connect();
          const connB = await local.database.connect();
          try {
            const { rows: [{ pid: pidB }] } = await connB.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
            await connA.query('BEGIN');
            if (scenario === 'alias-update') {
              await connA.query(`UPDATE "ArchiveErasure" SET hardware_digest=sha256(convert_to('hardware-1','UTF8')) WHERE site_id='other-site'`);
            } else {
              await connA.query(`INSERT INTO "ArchiveErasure" (site_id, hardware_digest, key_prefix, objects)
                VALUES ('s2', sha256(convert_to('hardware-1','UTF8')), '', '[]')`);
            }

            const claimPromise = connB.query<{ changed: boolean }>(`SELECT ${fn}('s1','u1',1,$1) AS changed`, [key]);
            expect(await waitForAnyLockWaiter()).toBe(pidB);
            await connA.query('COMMIT');

            const claimResult = await claimPromise;
            expect(claimResult.rows[0].changed).toBe(false);
            expect(await roleFor('s1', 'u1')).toEqual({ role: 'member', basis: 'tesla' });
          } finally {
            await connA.query('ROLLBACK').catch(() => undefined);
            connA.release();
            connB.release();
          }
        }
      },
    );

    it('serializes real verified-site automatic joins with Home locks and rejects stale membership snapshots', async () => {
      const joins = new SiteMembershipJoinRepo();
      const info = { id: 'hardware-1', site_name: 'Home', installation_date: '2025-01-01T00:00:00Z', installation_time_zone: 'UTC' } as EnergySiteInfo;
      await local.database.query(`
        DELETE FROM "Site" WHERE id='s2';
        INSERT INTO "User" (id, refresh_token, auth_status, tesla_refresh_state) VALUES ('u3', 'r3', 'active', 'ready');
      `);
      const { fn, key } = await prepareClaimableSite('self-service');
      const observedMembers = await joins.membersForHardware('hardware-1');
      expect(observedMembers.map(m => m.user_id)).toEqual(['u1']);

      // 1. Automatic join must lock Site before touching Home/SiteMember, preventing AB-BA deadlock with claims.
      const connA = await local.database.connect();
      try {
        await connA.query('BEGIN');
        await connA.query(`SELECT id FROM "Site" WHERE id='s1' FOR NO KEY UPDATE`);
        const joinPromise = joins.commitDecision({
          userId: 'u3', teslaId: 'tesla-u3', info, hardwareId: 'hardware-1',
          observedMembers, verifiedSiteId: 's1', fetchedAt: new Date(),
        });
        expect(await waitForAnyLockWaiter()).toBeGreaterThan(0);
        // Fails with 55P03 if commitDecision inserts into SiteMember (locking Home) before locking Site.
        await connA.query(`SELECT h.id FROM "Home" h
          JOIN "UtilityService" u ON u.home_id=h.id
          JOIN "Site" s ON s.utility_service_id=u.id
          WHERE s.id='s1' FOR UPDATE NOWAIT`);
        const claimed = await connA.query<{ changed: boolean }>(`SELECT ${fn}('s1','u1',1,$1) AS changed`, [key]);
        expect(claimed.rows[0].changed).toBe(true);
        await connA.query('COMMIT');
        expect(await joinPromise).toEqual({ kind: 'joined', siteId: 's1' });
      } finally {
        await connA.query('ROLLBACK').catch(() => undefined);
        connA.release();
      }

      // 2. If the verified member is removed while commitDecision waits on Site, it must return retry without joining.
      await local.database.query(`DELETE FROM "SiteMember" WHERE site_id='s1' AND user_id='u3'`);
      const freshObserved = await joins.membersForHardware('hardware-1');
      const connRemove = await local.database.connect();
      try {
        await connRemove.query('BEGIN');
        await connRemove.query(`SELECT id FROM "Site" WHERE id='s1' FOR UPDATE`);
        await connRemove.query(`DELETE FROM "SiteMember" WHERE site_id='s1' AND user_id='u1'`);
        await connRemove.query(`UPDATE "Site" SET orphaned_at=now() WHERE id='s1'`);
        const joinPromise = joins.commitDecision({
          userId: 'u3', teslaId: 'tesla-u3', info, hardwareId: 'hardware-1',
          observedMembers: freshObserved, verifiedSiteId: 's1', fetchedAt: new Date(),
        });
        await waitForAnyLockWaiter();
        await connRemove.query('COMMIT');
        expect(await joinPromise).toEqual({ kind: 'retry' });
        expect((await local.database.query(`SELECT 1 FROM "SiteMember" WHERE site_id='s1' AND user_id='u3'`)).rowCount).toBe(0);
      } finally {
        await connRemove.query('ROLLBACK').catch(() => undefined);
        connRemove.release();
      }

      // 3. If the target Site is deleted while commitDecision waits on Site, it returns retry cleanly.
      await local.database.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ('s1', 'u1', 's1')`);
      const beforeDelete = await joins.membersForHardware('hardware-1');
      const connDelete = await local.database.connect();
      try {
        await connDelete.query('BEGIN');
        await connDelete.query(`SELECT id FROM "Site" WHERE id='s1' FOR UPDATE`);
        await connDelete.query(`DELETE FROM "Site" WHERE id='s1'`);
        const joinPromise = joins.commitDecision({
          userId: 'u3', teslaId: 'tesla-u3', info, hardwareId: 'hardware-1',
          observedMembers: beforeDelete, verifiedSiteId: 's1', fetchedAt: new Date(),
        });
        await waitForAnyLockWaiter();
        await connDelete.query('COMMIT');
        expect(await joinPromise).toEqual({ kind: 'retry' });
      } finally {
        await connDelete.query('ROLLBACK').catch(() => undefined);
        connDelete.release();
      }
    });

    it('locks User before Site in explicit verified rejoins and SiteRepo.removeDeadMember', async () => {
      const joins = new SiteMembershipJoinRepo();
      const sites = new SiteRepo();
      const info = { id: 'hardware-1', site_name: 'Home', installation_date: '2025-01-01T00:00:00Z', installation_time_zone: 'UTC' } as EnergySiteInfo;
      await local.database.query(`
        DELETE FROM "Site" WHERE id='s2';
        INSERT INTO "User" (id, refresh_token, auth_status, tesla_refresh_state) VALUES ('u3', 'r3', 'active', 'ready');
        INSERT INTO "HomeMembership" (home_id, account_id, role, basis)
          SELECT u.home_id, 'u3', 'member', 'explicit'
          FROM "Site" s JOIN "UtilityService" u ON u.id=s.utility_service_id WHERE s.id='s1';
      `);
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', 'home');
      const observedMembers = await joins.membersForHardware('hardware-1');

      // 1. Explicit verified rejoin locks User('u3') before Site('s1'), avoiding User/Site deadlock with deletion.
      const connDel = await local.database.connect();
      try {
        await connDel.query('BEGIN');
        await connDel.query(`SELECT id FROM "User" WHERE id='u3' FOR UPDATE`);
        const rejoinPromise = joins.commitDecision({
          userId: 'u3', teslaId: 'tesla-u3', info, hardwareId: 'hardware-1',
          observedMembers, verifiedSiteId: 's1', fetchedAt: new Date(),
        });
        await waitForAnyLockWaiter();
        // Fails with 55P03 if commitDecision locked Site('s1') before User('u3').
        await connDel.query(`SELECT id FROM "Site" WHERE id='s1' FOR UPDATE NOWAIT`);
        await connDel.query('COMMIT');
        expect(await rejoinPromise).toEqual({ kind: 'joined', siteId: 's1' });
      } finally {
        await connDel.query('ROLLBACK').catch(() => undefined);
        connDel.release();
      }

      // 2. SiteRepo.removeDeadMember locks User before Site, matching claim_home_admin / accept_home_admin order.
      await local.database.query(`
        UPDATE "User" SET auth_status='revoked', auth_lost_at=now()-interval '15 days' WHERE id='u1';
        UPDATE "SiteMember" SET last_seen_in_tesla_at=now()-interval '15 days' WHERE site_id='s1' AND user_id='u1';
      `);
      const connClaim = await local.database.connect();
      try {
        await connClaim.query('BEGIN');
        await connClaim.query(`SELECT id FROM "User" WHERE id='u1' FOR NO KEY UPDATE`);
        const removePromise = sites.removeDeadMember('s1', 'u1', 's1');
        await waitForAnyLockWaiter();
        // Fails with 55P03 if removeDeadMember locked Site('s1') before User('u1').
        await connClaim.query(`SELECT id FROM "Site" WHERE id='s1' FOR NO KEY UPDATE NOWAIT`);
        await connClaim.query('COMMIT');
        expect(await removePromise).toBe(true);
      } finally {
        await connClaim.query('ROLLBACK').catch(() => undefined);
        connClaim.release();
      }
    });

    it('preserves explicitly claimed Home history during orphan purge even when HOME_MEMBERSHIP_READS is unset', async () => {
      const sites = new SiteRepo();
      const { fn, key } = await prepareClaimableSite('self-service');
      const claimed = await local.database.query<{ changed: boolean }>(`SELECT ${fn}('s1','u1',1,$1) AS changed`, [key]);
      expect(claimed.rows[0].changed).toBe(true);

      await local.database.query(`
        DELETE FROM "SiteMember" WHERE site_id='s1';
        INSERT INTO "EnergyDayArchive" (site_id, sample_count, status) VALUES ('s1', 288, 'complete');
        UPDATE "Site" SET orphaned_at = now() - interval '31 days' WHERE id='s1';
      `);
      vi.stubEnv('SITE_MEMBERSHIP_ENABLED', 'true');
      vi.stubEnv('HOME_MEMBERSHIP_READS', '');

      expect(await sites.purgeOrphanedSites()).toEqual([]);
      expect((await local.database.query(`SELECT id FROM "Site" WHERE id='s1'`)).rows).toHaveLength(1);
      expect((await local.database.query(`SELECT id FROM "EnergyDayArchive" WHERE site_id='s1'`)).rows).toHaveLength(1);
    });
  });
});
