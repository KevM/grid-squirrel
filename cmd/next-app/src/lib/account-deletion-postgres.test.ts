import { afterAll, describe, expect, it, vi } from 'vitest';
import { readdir, readFile } from 'node:fs/promises';
import { retryArchiveErasure } from '../../scripts/retry-archive-erasure';
import { purgeSiteObjects } from './history-archive/post-delete-sweep';
import { attemptErasure } from './history-archive/erasure';
import { MemoryObjectStore } from './history-archive/memory-object-store';
import { randomUUID } from 'node:crypto';

const local = vi.hoisted(() => ({ database: undefined as unknown as import('pg').Pool }));
vi.mock('./db', () => ({ pool: {
  query: (...args: unknown[]) => Reflect.apply(local.database.query, local.database, args),
  connect: () => local.database.connect(),
} }));

const send = vi.hoisted(() => vi.fn());
vi.mock('./email/send-email', () => ({ sendEmail: send }));

import { recordSupportAccess, supportHistory } from './support-access/audit';
import { AccountDeletionRepo, ActiveBatterySaverError } from './account-deletion-repo';
import { purgeSupportAudits } from './support-access/retention';
import { listGrants, revokeGrant } from './support-access/grants';
vi.mock('./site-membership-flag', () => ({ siteMembershipEnabled: () => true }));
import { BatteryHoldRepo } from './battery-hold-repo';
import { createActivityTestDatabase, safeActivityTestSocket as safeSocket } from './battery-hold-activity-test-db';

// Mirrors the production foreign keys for the tables this test creates by hand.
const TARIFF_TABLES = `
  CREATE TABLE "Tariff" (
    id serial PRIMARY KEY,
    site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
    source text NOT NULL DEFAULT 'tesla',
    created_by_user_id text REFERENCES "User"(id) ON DELETE SET NULL
  );
  CREATE TABLE "TariffSeason" (id serial PRIMARY KEY, tariff_id int NOT NULL REFERENCES "Tariff"(id) ON DELETE CASCADE);
  CREATE TABLE "TariffSchedule" (id serial PRIMARY KEY, season_id int NOT NULL REFERENCES "TariffSeason"(id) ON DELETE CASCADE);
  CREATE TABLE "TariffEffectivePeriod" (
    id serial PRIMARY KEY,
    site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE,
    tariff_id int NOT NULL REFERENCES "Tariff"(id) ON DELETE CASCADE,
    effective_from date NOT NULL,
    effective_to date,
    source text NOT NULL DEFAULT 'manual',
    updated_by_user_id text REFERENCES "User"(id) ON DELETE SET NULL
  );
  CREATE TABLE "SiteTariffReattribution" (
    site_id text PRIMARY KEY REFERENCES "Site"(id) ON DELETE CASCADE,
    status text NOT NULL DEFAULT 'idle',
    generation int NOT NULL DEFAULT 1,
    from_date date NOT NULL,
    requested_by_user_id text REFERENCES "User"(id) ON DELETE SET NULL
  );`;
const ARCHIVE_TABLE = `
  CREATE TABLE "EnergyDayArchive" (
    site_id text NOT NULL REFERENCES "Site"(id) ON DELETE CASCADE, day_start date NOT NULL, revision int NOT NULL,
    archive_bucket text, archive_object text,
    PRIMARY KEY (site_id, day_start, revision));
  CREATE TABLE "SiteDayYearFile" (site_id text REFERENCES "Site"(id) ON DELETE CASCADE, bucket text, object_key text);
  CREATE TABLE "ArchiveObjectTombstone" (bucket text, object_key text);`;
const OTHER_TABLES = `
  ALTER TABLE "User"
    ADD COLUMN IF NOT EXISTS refresh_token text,
    ADD COLUMN IF NOT EXISTS auth_status text,
    ADD COLUMN IF NOT EXISTS email text,
    ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
    ADD COLUMN IF NOT EXISTS tesla_email text,
    ADD COLUMN IF NOT EXISTS display_name text,
    ADD COLUMN IF NOT EXISTS tesla_refresh_state text DEFAULT 'ready';
  ALTER TABLE "Site"
    ADD COLUMN IF NOT EXISTS name text NOT NULL DEFAULT 'Home',
    ADD COLUMN IF NOT EXISTS json jsonb;
  CREATE TABLE "EnergyDaySummary" (
    site_id text NOT NULL, day_start date NOT NULL, revision int NOT NULL,
    tariff_id int NOT NULL REFERENCES "Tariff"(id), tariff_schedule_id int REFERENCES "TariffSchedule"(id),
    FOREIGN KEY (site_id, day_start, revision) REFERENCES "EnergyDayArchive"(site_id, day_start, revision) ON DELETE CASCADE);
  CREATE TABLE "TrmnlInstallation" (id serial PRIMARY KEY, site_id text NOT NULL);
  CREATE TABLE "MobileLoginHandoff" (id serial PRIMARY KEY, user_id text NOT NULL);
  CREATE TABLE "SystemAnnouncement" (id serial PRIMARY KEY, author_id text REFERENCES "User"(id));`;

async function applyMigrationsTwice(): Promise<void> {
  const siteMemberSql = await readFile('db-migrations/20261109135834_add_site_member.sql', 'utf8');
  await local.database.query(siteMemberSql);
  await local.database.query(siteMemberSql);

  const files = await readdir('db-migrations');
  for (const suffix of ['_archive_erasure_evidence.sql', '_pause_reconnection_during_archive_erasure.sql', '_pause_archive_hardware_reconnection.sql', '_guard_archive_aliases_and_orphan_purge.sql', '_guard_learned_archive_aliases.sql', '_tesla_tariff_sync_attempt.sql', '_email_sign_in_challenge.sql', '_tariff_attempt_account_erasure.sql', '_battery_reserve_verification.sql', '_user_account_deletion_cascades.sql', '_add_site_load_profile.sql', '_add_calendar_ev_forecast.sql']) {
    const file = files.find(name => name.endsWith(suffix));
    if (!file) throw new Error(`Migration ${suffix} not found`);
    const sql = await readFile(`db-migrations/${file}`, 'utf8');
    await local.database.query(sql);
    await local.database.query(sql);
  }
  // Model pre-constraint rows too, including places without a current membership.
  await local.database.query('ALTER TABLE "SiteIgnoredLocation" ADD COLUMN created_by_user_id text');
}

/** A car job, a calendar the user subscribed, one trip, one ignored place and one charge snapshot. */
async function seedCalendar(userId: string, siteId: string): Promise<string> {
  const db = local.database;
  const subscriptionId = `cal-${userId}-${siteId}`;
  await db.query(
    `INSERT INTO "SiteLoadProfile" (id, site_id, name, kind, energy_kwh, duration_hours, car_settings)
     VALUES ('car', $1, 'Car', 'car', 30, 4, '{"capacityKwh":60}') ON CONFLICT DO NOTHING`,
    [siteId],
  );
  await db.query(
    `INSERT INTO "SiteCalendarSubscription" (id, site_id, created_by_user_id, label, encrypted_url, url_host)
     VALUES ($1, $2, $3, 'Family', 'enc:v1:k:x:y', 'calendar.example.com')`,
    [subscriptionId, siteId, userId],
  );
  await db.query(
    `INSERT INTO "SiteCalendarTripForecast" (site_id, subscription_id, vehicle_job_id, event_uid_hash, trip_date,
       start_at, end_at, display_title, location_hash)
     VALUES ($1, $2, 'car', $3, '2026-12-08', now(), now(), 'Soccer', 'h')`,
    [siteId, subscriptionId, `uid-${subscriptionId}`],
  );
  await db.query(
    `INSERT INTO "SiteIgnoredLocation" (site_id, created_by_user_id, normalized_location_hash, label) VALUES ($1, $2, $3, 'Office')
     ON CONFLICT DO NOTHING`,
    [siteId, userId, `h-${userId}`],
  );
  await db.query(
    `INSERT INTO "VehicleSocSnapshot" (site_id, vehicle_job_id, soc_pct, source, confidence, recorded_at)
     VALUES ($1, 'car', 50, 'manual', 'anchored', now())`,
    [siteId],
  );
  return subscriptionId;
}

const CALENDAR_TABLES = ['SiteLoadProfile', 'SiteCalendarSubscription', 'SiteCalendarTripForecast', 'SiteIgnoredLocation', 'VehicleSocSnapshot'];

async function seedAccount(userId: string, siteId: string, name = 'Home'): Promise<void> {
  const db = local.database;
  await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES ($1, $2, \'active\')', [userId, `rt-${userId}`]);
  await db.query(
    'INSERT INTO "Site" (id, user_id, name, tesla_hardware_id, tesla_connection_user_id) VALUES ($1, $2, $3, $4, NULL)',
    [siteId, userId, name, `hw-${siteId}`],
  );
  await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES ($1, $2, $1)', [siteId, userId]);
  await db.query('UPDATE "Site" SET tesla_connection_user_id = $1 WHERE id = $2', [userId, siteId]);
  const tariff = (await db.query('INSERT INTO "Tariff" (site_id, source, created_by_user_id) VALUES ($1, \'manual\', $2) RETURNING id', [siteId, userId])).rows[0].id;
  const season = (await db.query('INSERT INTO "TariffSeason" (tariff_id) VALUES ($1) RETURNING id', [tariff])).rows[0].id;
  const schedule = (await db.query('INSERT INTO "TariffSchedule" (season_id) VALUES ($1) RETURNING id', [season])).rows[0].id;
  await db.query(
    `INSERT INTO "TariffEffectivePeriod" (site_id, tariff_id, effective_from, source, updated_by_user_id)
     VALUES ($1, $2, '2026-01-01', 'manual', $3)`,
    [siteId, tariff, userId],
  );
  await db.query(
    `INSERT INTO "SiteTariffReattribution" (site_id, status, from_date, requested_by_user_id)
     VALUES ($1, 'idle', '2026-01-01', $2)`,
    [siteId, userId],
  );
  await db.query(`INSERT INTO "EnergyDayArchive" VALUES ($1, '2026-01-01', 1)`, [siteId]);
  await db.query(`INSERT INTO "EnergyDaySummary" VALUES ($1, '2026-01-01', 1, $2, $3)`, [siteId, tariff, schedule]);
  await db.query('INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES ($1, $2)', [siteId, userId]);
  await db.query('INSERT INTO "MobileLoginHandoff" (user_id) VALUES ($1)', [userId]);
  await db.query('INSERT INTO "SystemAnnouncement" (author_id) VALUES ($1)', [userId]);
}

const countFor = async (table: string, column: string, value: string): Promise<number> =>
  Number((await local.database.query(`SELECT count(*) FROM "${table}" WHERE ${column} = $1`, [value])).rows[0].count);

const insertActiveHold = (siteId: string, startedBy = 'leaving') => local.database.query(`
  INSERT INTO "BatteryHold" (site_id, status, original_reserve, target_reserve, parked_soc, baseline_load_w, safety_expires_at, started_by_user_id)
  VALUES ($1, 'active', 20, 100, 90, 500, now() + interval '1 hour', $2)`, [siteId, startedBy]);

describe.skipIf(!safeSocket)('AccountDeletionRepo isolated PostgreSQL', () => {
  afterAll(async () => { await local.database?.end(); });

  it('sends the start email only for a still-pending support grant', async () => {
    const db = local.database = await createActivityTestDatabase('support_notification');
    await db.query(TARIFF_TABLES + ARCHIVE_TABLE + OTHER_TABLES);
    await applyMigrationsTwice();
    await seedAccount('customer', 'home');
    for (const migration of ['20261220154901_support_access_audit', '20261220154918_support_access_grants']) {
      await db.query(await readFile(`db-migrations/${migration}.sql`, 'utf8'));
    }
    await db.query(`UPDATE "User" SET email = 'customer@example.invalid', email_verified_at = now() WHERE id = 'customer';
      INSERT INTO "User" (id, roles) VALUES ('operator', ARRAY['admin'])`);
    send.mockResolvedValue({ status: 'sent' });
    for (const state of ['revoked', 'started', 'pending']) {
      const grantId = randomUUID();
      await db.query(`INSERT INTO "SupportAccessGrant" (id, site_id, customer_id, admin_id, reason, started, revoked_at)
        VALUES ($1, 'home', 'customer', 'operator', 'History', $2, CASE WHEN $3 THEN now() END)`,
      [grantId, state === 'started', state === 'revoked']);
      const accepted = await recordSupportAccess({ action: 'started', customerId: 'customer', siteId: 'home',
        adminId: 'operator', grantId, reason: 'History', occurredAt: new Date(), categories: [] })
        .then(() => true, () => false);
      expect(accepted).toBe(state === 'pending');
      expect(send.mock.calls.length).toBe(state === 'pending' ? 1 : 0);
    }
  });

  it('permanently closes active and pending grants on demotion and requires fresh consent', async () => {
    await local.database?.end();
    const db = local.database = await createActivityTestDatabase('support_demotion');
    await db.query(TARIFF_TABLES + ARCHIVE_TABLE + OTHER_TABLES);
    await applyMigrationsTwice();
    await seedAccount('customer', 'home');
    for (const migration of ['20261220154901_support_access_audit', '20261220154918_support_access_grants']) {
      await db.query(await readFile(`db-migrations/${migration}.sql`, 'utf8'));
    }
    await db.query(`INSERT INTO "User" (id, roles) VALUES ('first', ARRAY['admin']), ('second', ARRAY['admin']), ('former', NULL)`);
    const grant = (admin: string, started: boolean) => db.query(`INSERT INTO "SupportAccessGrant"
      (site_id, customer_id, admin_id, reason, started) VALUES ('home', 'customer', $1, 'History', $2)`, [admin, started]);
    await db.query(`INSERT INTO "User" (id, roles, is_active) VALUES ('disabled', ARRAY['admin'], false)`);
    await grant('disabled', true);
    await grant('former', true);
    await grant('first', true);
    await grant('first', false);
    await grant('second', true);
    const migration = await readFile('db-migrations/20261220183004_end_support_on_demotion.sql', 'utf8');
    await db.query(migration);
    await db.query(migration);
    const open = async (admin: string) => (await db.query(`SELECT 1 FROM "SupportAccessGrant"
      WHERE admin_id = $1 AND revoked_at IS NULL`, [admin])).rowCount;
    expect(await open('former')).toBe(0);
    expect(await open('disabled')).toBe(0);
    await db.query(`UPDATE "User" SET roles = ARRAY['admin', 'other'] WHERE id = 'first'`);
    expect(await open('first')).toBe(2);
    const checkConcurrentInsert = async (sql: string) => {
      const change = await db.connect();
      try {
        await change.query('BEGIN');
        await change.query(sql);
        const writer = await db.connect();
        try {
          await writer.query("BEGIN; SET LOCAL lock_timeout = '200ms'");
          const blocked = await writer.query(`INSERT INTO "SupportAccessGrant" (site_id, customer_id, admin_id, reason)
            VALUES ('home', 'customer', 'first', 'History')`).then(() => false, error => error.code === '55P03');
          expect(blocked).toBe(true);
        } finally {
          await writer.query('ROLLBACK');
          writer.release();
        }
        await change.query('COMMIT');
      } finally {
        change.release(true);
      }
    };
    await checkConcurrentInsert(`UPDATE "User" SET roles = NULL WHERE id = 'first'`);
    expect(await open('first')).toBe(0);
    expect((await grant('first', true)).rowCount).toBe(0);
    await db.query(`UPDATE "User" SET roles = ARRAY['admin'] WHERE id = 'first'`);
    expect(await open('first')).toBe(0);
    expect(await open('second')).toBe(1);
    expect((await db.query(`SELECT 1 FROM "SupportAccessGrant" WHERE admin_id = 'first'
      AND started AND revoked_at IS NOT NULL AND NOT end_recorded`)).rowCount).toBe(1);
    await grant('first', true);
    expect(await open('first')).toBe(1);
    await grant('second', false);
    await db.query(`UPDATE "User" SET is_active = false WHERE id = 'second'`);
    expect(await open('second')).toBe(0);
    expect((await grant('second', false)).rowCount).toBe(0);
    await db.query(`UPDATE "User" SET is_active = true WHERE id = 'second'`);
    expect(await open('second')).toBe(0);
    expect((await grant('second', false)).rowCount).toBe(1);
    expect(await open('first')).toBe(1);

    // Upgrade with an inactive customer and both active and pending grants.
    await db.query(`UPDATE "User" SET is_active = false WHERE id = 'customer'`);
    const customerMigration = await readFile('db-migrations/20261220185801_end_support_on_customer_deactivation.sql', 'utf8');
    await db.query(customerMigration);
    await db.query(customerMigration);
    const reactivate = async () => {
      expect((await grant('first', false)).rowCount).toBe(0);
      await db.query(`UPDATE "User" SET is_active = true WHERE id = 'customer'`);
      expect(await open('first')).toBe(0);
      expect(await open('second')).toBe(0);
      expect((await grant('first', true)).rowCount).toBe(1);
      expect((await grant('second', false)).rowCount).toBe(1);
    };
    await reactivate();
    await checkConcurrentInsert(`UPDATE "User" SET is_active = false WHERE id = 'customer'`);
    await reactivate();
  });

  it('closes support and removes only departing grants after the household migrations', async () => {
    await local.database?.end();
    const db = local.database = await createActivityTestDatabase('account_deletion_household');
    await db.query(TARIFF_TABLES + ARCHIVE_TABLE + OTHER_TABLES);
    await applyMigrationsTwice();
    await seedAccount('leaver', 'shared');
    await seedAccount('keeper', 'other');
    await db.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
      VALUES ('shared', 'keeper', 'second')`);
    await db.query(`INSERT INTO "SiteIgnoredLocation" (site_id, created_by_user_id, normalized_location_hash, label)
      VALUES ('other', 'leaver', 'former', 'Former')`);
    for (const migration of [
      '20261125111815_oauth_mcp', '20261220154901_support_access_audit',
      '20261220154918_support_access_grants', '20261220183000_shared_home_privacy',
    ]) {
      await db.query(await readFile(`db-migrations/${migration}.sql`, 'utf8'));
    }
    const retention = await readFile('db-migrations/20261221002730_support_audit_retention.sql', 'utf8');
    await db.query(retention);
    await db.query(retention);
    const heartbeat = await readFile('db-migrations/20261221071353_support_audit_purge_heartbeat.sql', 'utf8');
    await db.query(heartbeat);
    await db.query(heartbeat);
    await seedAccount('solo', 'sole');
    await seedCalendar('leaver', 'shared');
    await seedCalendar('keeper', 'shared');
    await db.query(`INSERT INTO "User" (id, roles) VALUES ('operator', ARRAY['admin'])`);
    await db.query(`WITH grants AS (
      INSERT INTO "SupportAccessGrant" (site_id, customer_id, admin_id, reason, started)
      SELECT site_id, user_id, 'operator', 'History', true FROM "SiteMember" WHERE site_id IN ('shared', 'sole')
      RETURNING *
    ) INSERT INTO "SupportAccessAudit" (grant_id, site_id, customer_id, admin_id, reason, started_at, notified)
      SELECT id::text, site_id, customer_id, admin_id, reason, created_at, true FROM grants`);
    await db.query(`INSERT INTO "SupportAccessView"
      SELECT grant_id, now(), CASE WHEN customer_id = 'keeper' THEN ARRAY['history_status']
        ELSE ARRAY['history_status', 'unrecognized'] END FROM "SupportAccessAudit"`);
    const keeperGrant = (await db.query(`SELECT id FROM "SupportAccessGrant" WHERE customer_id = 'keeper'`)).rows[0].id;
    expect((await supportHistory('keeper')).length).toBe(1);
    // A former membership no longer has a grant to cascade through.
    await db.query(`INSERT INTO "SupportAccessAudit"
      (grant_id, site_id, customer_id, admin_id, reason, started_at, ended_at, notified)
      VALUES ('former', 'other', 'leaver', 'operator', 'History', now() - interval '2 hours',
        now() - interval '1 hour', true)`);
    const previous = (await db.query(`SELECT grant_id FROM "SupportAccessAudit" WHERE customer_id <> 'keeper'`))
      .rows.map(row => row.grant_id);
    await new AccountDeletionRepo().deleteAccount('solo');
    await db.query(`WITH grants AS (
      INSERT INTO "OAuthGrant" (id, user_id, client_id, client_name, resource, scopes, max_expires_at, session_version)
      SELECT gen_random_uuid(), user_id, 'app', 'App', 'fixture', ARRAY['read'], now() + interval '1 day', 1
      FROM "SiteMember" WHERE site_id = 'shared' RETURNING id
    ) INSERT INTO "OAuthGrantSite" (grant_id, site_id) SELECT id, 'shared' FROM grants`);

    await db.query(`UPDATE "User" SET email = 'Leaver@example.test', email_verified_at = now(), tesla_email = 'car@example.test' WHERE id = 'leaver';
      UPDATE "User" SET email = 'car@example.test', email_verified_at = now() WHERE id = 'keeper';
      INSERT INTO "TeslaTariffSyncAttempt" (site_id, user_id, fingerprint, sent_content, status)
        VALUES ('shared', 'leaver', 'first', '{}', 'sending'), ('shared', 'keeper', 'second', '{}', 'confirmed');
      INSERT INTO "EmailChallenge" (id, purpose, email, user_id, link_hash, code_hash, expires_at)
        SELECT gen_random_uuid(), purpose, email, owner, 'fixture', 'fixture', now() + interval '10 minutes'
        FROM (VALUES ('sign_in', 'leaver@example.test', NULL), ('sign_in', 'CAR@example.test', NULL),
          ('sign_in', 'keeper@example.test', NULL), ('email_change', 'new@example.test', 'leaver'),
          ('email_change', 'leaver@example.test', 'keeper')) AS challenges(purpose, email, owner)`);
    await new AccountDeletionRepo().deleteAccount('leaver');
    expect(await countFor('TeslaTariffSyncAttempt', 'user_id', 'leaver')).toBe(0);
    expect(await countFor('TeslaTariffSyncAttempt', 'user_id', 'keeper')).toBe(1);
    expect((await db.query(`SELECT 1 FROM "TeslaTariffSyncAttempt" WHERE status = 'sending' AND user_id IS NULL`)).rowCount).toBe(1);
    expect(await countFor('EmailChallenge', 'user_id', 'keeper')).toBe(1);
    expect(await countFor('EmailChallenge', 'purpose', 'sign_in')).toBe(2);
    expect(await countFor('EmailChallenge', 'email', 'CAR@example.test')).toBe(1);
    expect(await countFor('EmailChallenge', 'email', 'keeper@example.test')).toBe(1);
    expect(await countFor('EmailChallenge', 'user_id', 'leaver')).toBe(0);
    expect(await countFor('SupportAccessGrant', 'customer_id', 'leaver')).toBe(0);
    expect(await countFor('SupportAccessGrant', 'customer_id', 'keeper')).toBe(1);
    expect((await db.query(`SELECT 1 FROM "SupportAccessAudit" a JOIN "SupportAccessView" USING (grant_id)
      WHERE a.customer_id IS NULL AND site_id IS NULL AND reason IS NULL AND notified IS NULL
        AND admin_id = 'operator' AND ended_at IS NOT NULL AND deleted_at IS NOT NULL
        AND categories = ARRAY['history_status'] AND NOT (grant_id = ANY($1))`, [previous])).rowCount).toBe(2);
    expect((await db.query(`SELECT 1 FROM "SupportAccessAudit" WHERE deleted_at IS NOT NULL
      AND ended_at = started_at + interval '1 hour' AND grant_id <> 'former'`)).rowCount).toBe(1);
    await expect(db.query(`INSERT INTO "SupportAccessAudit"
      (grant_id, site_id, customer_id, admin_id, reason, started_at)
      VALUES ('late', 'shared', 'leaver', 'operator', 'History', now())`)
      .then(() => false, error => error.code === '23503')).resolves.toBe(true);
    expect((await supportHistory('leaver')).length).toBe(0);
    expect((await supportHistory('keeper'))[0].ended === null).toBe(true);
    expect((await listGrants('shared', 'leaver')).length).toBe(0);
    expect(await revokeGrant('shared', keeperGrant, 'leaver')).toBe(false);
    expect((await listGrants('shared', 'keeper')).length).toBe(1);
    expect(await revokeGrant('shared', keeperGrant, 'keeper')).toBe(true);
    expect(await revokeGrant('shared', keeperGrant, 'keeper')).toBe(false);
    const history = await supportHistory('keeper');
    expect(history.length).toBe(1);
    expect(history[0].ended instanceof Date && history[0].reason === 'History'
      && history[0].categories.join() === 'history_status').toBe(true);
    expect((await db.query(`SELECT 1 FROM "SupportAccessAudit" WHERE customer_id = 'keeper'
      AND site_id = 'shared' AND reason = 'History' AND notified AND ended_at IS NOT NULL`)).rowCount).toBe(1);

    const client = await db.connect();
    try {
      await client.query('BEGIN');
      await client.query(`SET LOCAL TIME ZONE 'America/Chicago'`);
      const purge = async () => (await client.query('SELECT purge_support_audits()::int AS n')).rows[0].n;
      await client.query(`UPDATE "SupportAccessAudit" SET deleted_at = now() - interval '2136 hours' + interval '1 microsecond'
        WHERE deleted_at IS NOT NULL`);
      expect(await purge()).toBe(0);
      // The morning snapshot just missed eligibility. Simulate a second
      // snapshot twelve hours and five minutes later, before the hard cap.
      await client.query(`UPDATE "SupportAccessAudit" SET deleted_at = deleted_at - interval '12 hours 5 minutes'
        WHERE grant_id = (SELECT min(grant_id) FROM "SupportAccessAudit" WHERE deleted_at IS NOT NULL)`);
      await client.query('SAVEPOINT delayed_purge');
      await client.query(`UPDATE "SupportAuditPurgeClock" SET last_slot = last_slot - interval '24 hours'`);
      const delayed = await purgeSupportAudits(client);
      expect(delayed.missed).toBe(true);
      expect((await purgeSupportAudits(client)).missed).toBe(false);
      expect(delayed.removed).toBe(1);
      expect(delayed.overdue).toBe(false);
      await client.query('ROLLBACK TO SAVEPOINT delayed_purge');
      await client.query(`UPDATE "SupportAccessAudit" SET deleted_at = now() - interval '2136 hours'
        WHERE deleted_at IS NOT NULL;
        UPDATE "SupportAccessAudit" SET preserve_until = now() + interval '1 microsecond'
        WHERE grant_id = (SELECT min(grant_id) FROM "SupportAccessAudit" JOIN "SupportAccessView" USING (grant_id)
          WHERE deleted_at IS NOT NULL)`);
      const outcome = await purgeSupportAudits(client);
      expect(outcome.removed).toBe(2);
      expect(outcome.overdue).toBe(false);
      expect((await client.query('SELECT 1 FROM "SupportAccessView"')).rowCount).toBe(2);
      expect(await purge()).toBe(0);
      await client.query(`UPDATE "SupportAccessAudit" SET deleted_at = now() - interval '2160 hours' - interval '1 second'
        WHERE preserve_until IS NOT NULL`);
      expect((await purgeSupportAudits(client)).overdue).toBe(false);
      await client.query(`UPDATE "SupportAccessAudit" SET preserve_until = now() WHERE preserve_until IS NOT NULL`);
      expect((await purgeSupportAudits(client)).removed).toBe(1);
      await client.query(`INSERT INTO "SupportAccessAudit"
        (grant_id, admin_id, started_at, ended_at, deleted_at, notified)
        VALUES ('late', 'operator', now() - interval '92 days', now() - interval '91 days', now() - interval '2161 hours', NULL)`);
      const late = await purgeSupportAudits(client);
      expect(late.overdue).toBe(true);
      expect(late.removed).toBe(1);
      expect(await purge()).toBe(0);
      expect((await client.query('SELECT 1 FROM "SupportAccessView"')).rowCount).toBe(1);
      await client.query('COMMIT');
    } finally {
      client.release();
    }
    expect(await countFor('OAuthGrant', 'user_id', 'leaver')).toBe(0);
    expect(await countFor('OAuthGrantSite', 'site_id', 'shared')).toBe(1);
    for (const table of ['SiteIgnoredLocation', 'SiteCalendarSubscription']) {
      expect(await countFor(table, 'created_by_user_id', 'leaver')).toBe(0);
      expect(await countFor(table, 'created_by_user_id', 'keeper')).toBe(1);
    }
  });

  it('removes orphan calendars, trips and ambiguous places while preserving a known owner', async () => {
    await local.database?.end();
    const db = local.database = await createActivityTestDatabase('calendar_legacy_cleanup');
    await db.query(TARIFF_TABLES + ARCHIVE_TABLE + OTHER_TABLES);
    await applyMigrationsTwice();
    await seedAccount('current', 'home');
    await seedAccount('former', 'other');
    await seedCalendar('current', 'home');
    await seedCalendar('former', 'home');
    await seedCalendar('former', 'other');
    await db.query('UPDATE "SiteIgnoredLocation" SET created_by_user_id = NULL');
    await db.query(`UPDATE "SiteCalendarSubscription" SET created_by_user_id = NULL WHERE site_id = 'other'`);
    await db.query(await readFile('db-migrations/20261125111815_oauth_mcp.sql', 'utf8'));
    await db.query('CREATE TABLE "TrmnlManageHandoff" AS SELECT 1 AS id');
    const migration = await readFile('db-migrations/20261220183000_shared_home_privacy.sql', 'utf8');
    await db.query(migration);
    await db.query(migration);
    expect((await db.query('SELECT 1 FROM "TrmnlManageHandoff"')).rowCount).toBe(0);
    expect(await countFor('TrmnlInstallation', 'site_id', 'home')).toBe(1);
    for (const table of ['SiteCalendarSubscription', 'SiteCalendarTripForecast']) {
      expect(await countFor(table, 'site_id', 'home')).toBe(1);
      expect(await countFor(table, 'site_id', 'other')).toBe(0);
    }
    expect(await countFor('SiteIgnoredLocation', 'site_id', 'home')).toBe(0);
    expect(await countFor('SiteIgnoredLocation', 'site_id', 'other')).toBe(0);
  });

  // Trigger firing order follows creation order, and the plain Site cascade fails when
  // Tariff fires before EnergyDayArchive. Production has that order; both must work.
  describe.each([
    ['tariff_first', TARIFF_TABLES + ARCHIVE_TABLE],
    ['archive_first', ARCHIVE_TABLE + TARIFF_TABLES],
  ])('with foreign keys created %s', (order, tables) => {
    it('removes a sole-member site and everything the account owns, leaving other accounts alone', async () => {
      await local.database?.end();
      local.database = await createActivityTestDatabase(`account_deletion_${order}`);
      await local.database.query(tables + OTHER_TABLES);
      await applyMigrationsTwice();
      await seedAccount('leaving', 'site-a');
      await seedAccount('staying', 'site-b');
      await local.database.query(`UPDATE "SiteMember" SET tesla_energy_site_id='reinvite' WHERE site_id='site-a'`);
      const review = new AccountDeletionRepo();
      for (const shared of [true, false]) {
        vi.stubEnv('SITE_MEMBERSHIP_ENABLED', String(shared));
        try {
          const visible = async () => (await review.getSitesForDeletion('leaving', 'customer')).length;
          expect(await visible()).toBe(1);
          await local.database.query(`INSERT INTO "ArchiveErasure" (site_id,key_prefix,objects) VALUES ('site-a','','[]')`);
          expect(await visible()).toBe(0);
          await local.database.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE site_id='site-a';
            DELETE FROM "ArchiveErasure" WHERE site_id='site-a'`);
          expect(await visible()).toBe(0);
          expect((await review.getSitesForDeletion('leaving')).length).toBe(1);
          await local.database.query(`UPDATE "SiteMember" SET access_suspended_at=NULL WHERE site_id='site-a'`);
          expect(await visible()).toBe(1);
        } finally {
          vi.unstubAllEnvs();
        }
      }
      const confirmed = order === 'archive_first';
      await local.database.query(`UPDATE "User" SET email = 'legacy@example.test',
        email_verified_at = CASE WHEN $1 THEN now() END, tesla_email = 'fallback@example.test' WHERE id = 'leaving'`, [confirmed]);
      await local.database.query(`
        INSERT INTO "EmailChallenge" (id, purpose, email, link_hash, code_hash, expires_at)
        VALUES (gen_random_uuid(), 'sign_in', 'Fallback@example.test', 'fixture', 'fixture', now() + interval '10 minutes')`);
      await seedCalendar('leaving', 'site-a');
      await seedCalendar('staying', 'site-b');
      // Also verify a legacy TRMNL row with installed_by_user_id IS NULL cascades with a deleted site.
      await local.database.query('INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES ($1, NULL)', ['site-a']);

      const db = local.database;
      await db.query(`UPDATE "EnergyDayArchive" SET archive_bucket = 'fixture',
        archive_object = 'v1/site-a/month' WHERE site_id = 'site-a'`);
      await db.query(`INSERT INTO "SiteDayYearFile" VALUES ('site-a', 'fixture', 'v1/site-a/days/year')`);
      await db.query(`INSERT INTO "ArchiveObjectTombstone" VALUES
        ('fixture', 'v1/site-a/month'), ('fixture', 'v1/site-ab/month')`);
      vi.stubEnv('R2_HISTORY_BUCKET', 'fixture');
      vi.stubEnv('HISTORY_ARCHIVE_KEY_PREFIX', '');
      const result = await new AccountDeletionRepo().deleteAccount('leaving').finally(() => vi.unstubAllEnvs());

      const { rows: [job] } = await db.query(`SELECT id, objects, verify_by - requested_at = interval '168 hours' AS timely
        FROM "ArchiveErasure" WHERE site_id = 'site-a'`);
      expect((await db.query('SELECT object_key FROM "ArchiveObjectTombstone"')).rows)
        .toEqual([{ object_key: 'v1/site-ab/month' }]);
      expect(job.timely).toBe(true);
      expect(job.objects).toHaveLength(2);
      const store = new MemoryObjectStore('fixture');
      for (const key of ['v1/site-a/month', 'v1/site-a/days/year', 'v1/site-a/orphan', 'v1/site-ab/month']) {
        await store.put(key, Buffer.from('fixture'));
      }
      const remove = store.delete.bind(store);
      const reconnect = (id: string, hardware: string | null = 'hw-' + id) => db.query(
        `INSERT INTO "Site" (id, user_id, name, tesla_hardware_id) VALUES ($1, 'staying', 'Home', $2) ON CONFLICT DO NOTHING`, [id, hardware]);
      let blocked = false;
      let aliasBlocked = false;
      let calls = 0;
      vi.spyOn(store, 'delete').mockImplementation(async key => {
        if (!calls) {
          blocked = await reconnect('site-a').then(() => false, e => e.code === 'GS001');
          aliasBlocked = await reconnect('new-id', 'hw-site-a').then(() => false, e => e.code === 'GS001');
          await reconnect('site-ab');
        }
        if (++calls === 2) throw new Error('interrupted');
        await remove(key);
      });
      expect(await attemptErasure(db, job.id, store)).toBe('escalate');
      expect(blocked).toBe(true);
      expect(aliasBlocked).toBe(true);
      expect(await reconnect('reinvite', null).then(() => false, e => e.code === 'GS001')).toBe(true);
      expect(calls).toBe(2);
      const run = (args: string[]) => retryArchiveErasure(args, id => attemptErasure(db, id, store));
      expect(await run(['--retry', 'not-a-case'])).toBe('invalid');
      expect(await run(['--retry', job.id, job.id])).toBe('invalid');
      expect(await run(['--retry', job.id])).toBe('skipped');
      const retry = async () => db.query(`UPDATE "ArchiveErasure" SET retry_at = now() WHERE id = $1`, [job.id]);
      await retry();
      store.failNext('head', new Error('unavailable'));
      expect(await attemptErasure(db, job.id, store)).toBe('escalate');
      expect((await db.query(`SELECT verified_at, jsonb_array_length(objects) AS pending, escalate_at <= now() AS blocked
        FROM "ArchiveErasure" WHERE id = $1`, [job.id])).rows).toEqual([{ verified_at: null, pending: 3, blocked: true }]);
      await retry();
      expect((await Promise.all([run(['--retry', job.id]), attemptErasure(db, job.id, store)])).sort())
        .toEqual(['skipped', 'verified']);
      expect(await attemptErasure(db, job.id, store)).toBe('skipped');
      expect((await db.query(`SELECT checked_count, attempts, site_id, objects, verified_at <= verify_by AS timely
        FROM "ArchiveErasure" WHERE id = $1`, [job.id])).rows)
        .toEqual([{ checked_count: 3, attempts: 3, site_id: null, objects: null, timely: true }]);
      expect(await store.head('v1/site-ab/month')).not.toBeNull();

      expect(result).toEqual({ deletedSiteIds: ['site-a'], survivingSiteIds: [] });
      expect(await countFor('EmailChallenge', 'email', 'Fallback@example.test')).toBe(confirmed ? 1 : 0);
      expect(await countFor('User', 'id', 'leaving')).toBe(0);
      expect(await countFor('Site', 'id', 'site-a')).toBe(0);
      expect((await db.query('SELECT 1 FROM "ArchiveErasure" WHERE id=$1 AND hardware_digest IS NULL AND alias_digests IS NULL', [job.id])).rowCount).toBe(1);
      expect((await reconnect('new-id', 'hw-site-a')).rowCount).toBe(1);
      expect((await reconnect('reinvite', null)).rowCount).toBe(1);
      expect((await reconnect('site-a', 'different')).rowCount).toBe(1);
      await store.put('v1/site-a/replacement', Buffer.from('replacement'));
      const purge = (id: string) => purgeSiteObjects({ pool: db, objects: store, prefix: '' }, [id]);
      expect(await purge('site-a')).toBe(0);
      expect(await store.head('v1/site-a/replacement') !== null).toBe(true);
      await store.put('v1/orphan/year', Buffer.from('old'));
      let denied = false;
      vi.spyOn(store, 'delete').mockImplementation(async key => {
        denied = await reconnect('orphan').then(() => false, e => e.code === 'GS001');
        await remove(key);
      });
      expect(await purge('orphan')).toBe(1);
      expect(denied).toBe(true);
      expect((await reconnect('orphan')).rowCount).toBe(1);
      for (const table of ['SiteMember', 'Tariff', 'TariffEffectivePeriod', 'SiteTariffReattribution', 'EnergyDayArchive', 'EnergyDaySummary', 'TrmnlInstallation', ...CALENDAR_TABLES]) {
        expect(await countFor(table, 'site_id', 'site-a'), table).toBe(0);
        expect(await countFor(table, 'site_id', 'site-b'), table).toBe(1);
      }
      expect(await countFor('MobileLoginHandoff', 'user_id', 'leaving')).toBe(0);
      expect(await countFor('MobileLoginHandoff', 'user_id', 'staying')).toBe(1);
      expect(Number((await local.database.query('SELECT count(*) FROM "SystemAnnouncement" WHERE author_id IS NULL')).rows[0].count)).toBe(1);
    });

    it('keeps the original deadline through failed verification and a late recovery', async () => {
      const db = local.database;
      const { rows: [job] } = await db.query(`INSERT INTO "ArchiveErasure"
        (site_id, bucket, key_prefix, objects, requested_at, verify_by)
        VALUES ('gone', 'fixture', '', '[]', now() - interval '169 hours', now() - interval '1 hour')
        RETURNING id`);
      const store = new MemoryObjectStore('fixture');
      store.failNext('list', new Error('unavailable'));
      expect(await attemptErasure(db, job.id, store)).toBe('escalate');
      expect(await attemptErasure(db, job.id, store)).toBe('skipped');
      await db.query('UPDATE "ArchiveErasure" SET retry_at = now() WHERE id = $1', [job.id]);
      expect(await attemptErasure(db, job.id, store)).toBe('verified-late');
      expect((await db.query(`SELECT 1 FROM "ArchiveErasure" WHERE id = $1 AND attempts = 2
        AND verified_at > verify_by AND verify_by = requested_at + interval '168 hours'
        AND objects IS NULL AND retry_at IS NULL`, [job.id])).rowCount).toBe(1);
    });

    it('escalates immediately and caps attempts even when the provider acknowledges a no-op', async () => {
      const db = local.database;
      const { rows: [job] } = await db.query(`INSERT INTO "ArchiveErasure" (site_id, bucket, key_prefix, objects)
        VALUES ('gone', 'fixture', '', '[]') RETURNING id`);
      const store = new MemoryObjectStore('fixture');
      await store.put('v1/gone/orphan', Buffer.from('fixture'));
      const remove = vi.spyOn(store, 'delete').mockResolvedValue(undefined);
      store.failNext('list', new Error('unavailable'));
      for (let i = 0; i < 3; i++) {
        await db.query(`UPDATE "ArchiveErasure" SET retry_at = now() WHERE id = $1`, [job.id]);
        expect(await attemptErasure(db, job.id, store)).toBe('escalate');
      }
      expect(await attemptErasure(db, job.id, store)).toBe('skipped');
      expect(remove).toHaveBeenCalledTimes(2);
      expect((await db.query(`SELECT attempts, retry_at, verified_at, escalate_at <= now() AS blocked
        FROM "ArchiveErasure" WHERE id = $1`, [job.id])).rows)
        .toEqual([{ attempts: 3, retry_at: null, verified_at: null, blocked: true }]);
    });

    it('erases only manifest-listed production-named copies in the guarded Dev bucket', async () => {
      const db = local.database;
      const store = new MemoryObjectStore('pwusage-history-dev');
      await db.query("CREATE SCHEMA pwusage_env; CREATE TABLE pwusage_env.environment AS SELECT 'dev' AS name");
      try {
        for (const key of ['v1/gone/copied', 'v1/gone/unlisted', 'dev/v1/gone/day', 'v1/other/day']) {
          await store.put(key, Buffer.from('fixture'));
        }
        const { rows: [job] } = await db.query(`INSERT INTO "ArchiveErasure" (site_id, bucket, key_prefix, objects)
          VALUES ('gone', $1, 'dev/', $2) RETURNING id`, [store.bucket, JSON.stringify([{ bucket: store.bucket, key: 'v1/gone/copied' }])]);
        expect(await attemptErasure(db, job.id, store)).toBe('verified');
        expect(await store.head('v1/gone/copied') === null).toBe(true);
        expect(await store.head('dev/v1/gone/day') === null).toBe(true);
        expect(await store.head('v1/gone/unlisted') !== null).toBe(true);
        expect(await store.head('v1/other/day') !== null).toBe(true);
      } finally {
        await db.query('DROP TABLE pwusage_env.environment; DROP SCHEMA pwusage_env');
      }
    });

    it('keeps the manifest outstanding if the final listing cannot prove absence', async () => {
      const db = local.database;
      const { rows: [job] } = await db.query(`INSERT INTO "ArchiveErasure" (site_id, bucket, key_prefix, objects)
        VALUES ('gone', 'fixture', '', '[]') RETURNING id`);
      const store = new MemoryObjectStore('fixture');
      let listings = 0;
      store.list = async function* (_prefix: string, options?: { requireErasureEvidence: boolean }) {
        if (!options?.requireErasureEvidence) throw new Error('Missing verification request');
        if (++listings === 2) throw new Error('Unexpected listing scope');
        yield* [];
      };
      expect(await attemptErasure(db, job.id, store)).toBe('escalate');
      expect(listings).toBe(2);
      expect((await db.query(`SELECT 1 FROM "ArchiveErasure" WHERE id = $1 AND verified_at IS NULL
        AND site_id = 'gone' AND objects IS NOT NULL`, [job.id])).rowCount).toBe(1);
    });

    it('protects a surviving reference and rejects a different bucket', async () => {
      const db = local.database;
      await db.query(`UPDATE "EnergyDayArchive" SET archive_bucket = 'fixture', archive_object = 'v1/old/month'
        WHERE site_id = 'site-b'`);
      const { rows: [job] } = await db.query(`INSERT INTO "ArchiveErasure" (site_id, bucket, key_prefix, objects)
        VALUES ('old', 'fixture', '', '[]') RETURNING id`);
      for (const bucket of ['other', 'fixture']) {
        const store = new MemoryObjectStore(bucket);
        await store.put('v1/old/month', Buffer.from('fixture'));
        await db.query(`UPDATE "ArchiveErasure" SET retry_at = now() WHERE id = $1`, [job.id]);
        expect(await attemptErasure(db, job.id, store)).toBe('escalate');
        expect(await store.head('v1/old/month')).not.toBeNull();
      }
    });

    it('keeps a shared site and its history when another member remains, removing only the departing member and their TRMNL device', async () => {
      const db = local.database;
      await seedAccount('member-1', 'site-shared', 'Shared Home');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status, tesla_email) VALUES (\'member-2\', \'rt-2\', \'active\', \'two@example.com\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-shared\', \'member-2\', \'site-shared-2\')');
      await db.query('INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES (\'site-shared\', \'member-2\')');
      const departingCalendar = await seedCalendar('member-1', 'site-shared');
      const remainingCalendar = await seedCalendar('member-2', 'site-shared');

      await db.query(`INSERT INTO "SiteIgnoredLocation" (site_id, created_by_user_id, normalized_location_hash, label)
        VALUES ('site-shared', NULL, 'legacy', 'Unknown'), ('site-b', 'member-1', 'former', 'Former')`);
      const overview = await new AccountDeletionRepo().getSitesForDeletion('member-1');
      expect(overview).toEqual([
        { id: 'site-shared', name: 'Shared Home', shared: true, hasOtherUsableMember: true, otherMembers: ['t***@e***'], activeHoldOriginalReserve: null },
      ]);

      // The surviving calendar was parsed today, so a sync would otherwise get a 304 and keep its old plan.
      await db.query('UPDATE "SiteCalendarSubscription" SET last_parsed_at = now() WHERE id = $1', [remainingCalendar]);
      const result = await new AccountDeletionRepo().deleteAccount('member-1');
      expect(result).toEqual({ deletedSiteIds: [], survivingSiteIds: ['site-shared'] });
      expect(await countFor('User', 'id', 'member-1')).toBe(0);
      expect(await countFor('Site', 'id', 'site-shared')).toBe(1);
      expect(await countFor('ArchiveErasure', 'site_id', 'site-shared')).toBe(0);
      expect(await countFor('EnergyDayArchive', 'site_id', 'site-shared')).toBe(1);
      expect(await countFor('EnergyDaySummary', 'site_id', 'site-shared')).toBe(1);
      expect(await countFor('SiteMember', 'site_id', 'site-shared')).toBe(1);
      expect(await countFor('TrmnlInstallation', 'site_id', 'site-shared')).toBe(1);
      expect(await countFor('TariffEffectivePeriod', 'site_id', 'site-shared')).toBe(1);
      expect(await countFor('SiteTariffReattribution', 'site_id', 'site-shared')).toBe(1);
      const sharedPeriod = (await db.query('SELECT updated_by_user_id FROM "TariffEffectivePeriod" WHERE site_id = \'site-shared\'')).rows[0];
      expect(sharedPeriod.updated_by_user_id).toBeNull();
      // The departing member's calendar (a personal secret URL) and its trips go; the site's other data stays.
      expect(await countFor('SiteCalendarSubscription', 'id', departingCalendar)).toBe(0);
      expect(await countFor('SiteCalendarTripForecast', 'subscription_id', departingCalendar)).toBe(0);
      expect(await countFor('SiteCalendarSubscription', 'id', remainingCalendar)).toBe(1);
      expect(await countFor('SiteCalendarTripForecast', 'subscription_id', remainingCalendar)).toBe(1);
      // Its trips may have been chained through the departing calendar's stops: the next sync re-plans.
      expect((await db.query('SELECT last_parsed_at FROM "SiteCalendarSubscription" WHERE id = $1', [remainingCalendar])).rows[0])
        .toEqual({ last_parsed_at: null });
      expect(await countFor('SiteIgnoredLocation', 'created_by_user_id', 'member-1')).toBe(0);
      expect(await countFor('SiteIgnoredLocation', 'created_by_user_id', 'member-2')).toBe(1);
      expect(await countFor('SiteIgnoredLocation', 'site_id', 'site-shared')).toBe(2);
      expect(await countFor('VehicleSocSnapshot', 'site_id', 'site-shared')).toBe(2);
      const siteRow = (await db.query('SELECT user_id, tesla_connection_user_id FROM "Site" WHERE id = \'site-shared\'')).rows[0];
      expect(siteRow).toEqual({ user_id: null, tesla_connection_user_id: null });

      // Deleting the last remaining member now removes the site and its history.
      const second = await new AccountDeletionRepo().deleteAccount('member-2');
      expect(second).toEqual({ deletedSiteIds: ['site-shared'], survivingSiteIds: [] });
      expect(await countFor('Site', 'id', 'site-shared')).toBe(0);
      expect(await countFor('EnergyDaySummary', 'site_id', 'site-shared')).toBe(0);
    });

    it('allows deleting a member during an active Battery Saver session when another usable member remains on the site', async () => {
      const db = local.database;
      await seedAccount('member-hold-1', 'site-shared-hold');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'member-hold-2\', \'rt-hold-2\', \'active\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-shared-hold\', \'member-hold-2\', \'tesla-hold-2\')');
      await insertActiveHold('site-shared-hold', 'member-hold-1');

      await expect(new AccountDeletionRepo().deleteAccount('member-hold-1')).resolves.toEqual({
        deletedSiteIds: [],
        survivingSiteIds: ['site-shared-hold'],
      });
      expect(await countFor('BatteryHold', 'site_id', 'site-shared-hold')).toBe(1);
      await db.query('DELETE FROM "BatteryHold" WHERE site_id = \'site-shared-hold\'');
      await new AccountDeletionRepo().deleteAccount('member-hold-2');
    });

    it('keeps the recovery path until the latest restoration has confirmed readback', async () => {
      const db = local.database;
      const repo = new AccountDeletionRepo();
      await seedAccount('restore-owner', 'restore-home');
      await insertActiveHold('restore-home', 'restore-owner');
      await db.query(`UPDATE "BatteryHold" SET verify_result = 'confirmed' WHERE site_id = 'restore-home'`);
      await db.query(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now() WHERE site_id = 'restore-home'`);
      expect(await repo.deleteAccount('restore-owner')).toBe('awaiting_readback');
      expect(await countFor('User', 'id', 'restore-owner')).toBe(1);
      expect(await countFor('SiteMember', 'site_id', 'restore-home')).toBe(1);

      for (const result of ['mismatch', 'unavailable', 'invalid']) {
        await db.query(`UPDATE "BatteryHold" SET verify_result = $1, verify_due_at = NULL, verify_attempts = 3
          WHERE site_id = 'restore-home'`, [result]);
        expect(await repo.deleteAccount('restore-owner')).toBe('awaiting_readback');
        const retry = await db.query(`SELECT 1 FROM "BatteryHold" WHERE site_id = 'restore-home'
          AND verify_due_at IS NOT NULL AND status = 'restored' AND verify_result = $1`, [result]);
        expect(retry.rowCount).toBe(1);
      }
      const holds = new BatteryHoldRepo();
      const check = (await holds.claimReserveChecks()).find(row => row.site_id === 'restore-home');
      if (!check) throw new Error('Expected a queued restore check');
      expect(check.expected).toBe(20);
      expect(await repo.deleteAccount('restore-owner')).toBe('awaiting_readback');
      expect(await holds.finishReserveCheck(check, 'confirmed')).toBe(true);
      expect(await repo.deleteAccount('restore-owner')).not.toBe('awaiting_readback');
      expect(await countFor('User', 'id', 'restore-owner')).toBe(0);
    });

    it('does not permanently block deletion on stale or disconnected exhausted readbacks', async () => {
      const db = local.database;
      const repo = new AccountDeletionRepo();

      await seedAccount('stale-mismatch', 'stale-mismatch-home');
      await insertActiveHold('stale-mismatch-home', 'stale-mismatch');
      await db.query(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now() - interval '25 hours'
        WHERE site_id = 'stale-mismatch-home'`);
      await db.query(`UPDATE "BatteryHold" SET verify_result = 'mismatch', verify_due_at = NULL, verify_attempts = 3
        WHERE site_id = 'stale-mismatch-home'`);
      expect(await repo.deleteAccount('stale-mismatch')).not.toBe('awaiting_readback');
      expect(await countFor('User', 'id', 'stale-mismatch')).toBe(0);

      await seedAccount('disconnected-readback', 'disconnected-readback-home');
      await insertActiveHold('disconnected-readback-home', 'disconnected-readback');
      await db.query(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now()
        WHERE site_id = 'disconnected-readback-home'`);
      await db.query(`UPDATE "BatteryHold" SET verify_result = 'unavailable', verify_due_at = NULL, verify_attempts = 3
        WHERE site_id = 'disconnected-readback-home'`);
      await db.query(`UPDATE "User"
        SET refresh_token = NULL, auth_status = 'revoked', tesla_refresh_state = 'reconnect_required'
        WHERE id = 'disconnected-readback'`);
      expect(await repo.deleteAccount('disconnected-readback')).not.toBe('awaiting_readback');
      expect(await countFor('User', 'id', 'disconnected-readback')).toBe(0);
    });

    it('ignores historical restorations and checks superseded by a newer hold', async () => {
      for (const kind of ['historical', 'superseded']) {
        const db = local.database;
        await seedAccount(kind, kind);
        await insertActiveHold(kind, kind);
        await db.query(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now() WHERE site_id = $1`, [kind]);
        if (kind === 'historical') {
          await db.query(`UPDATE "BatteryHold" SET verify_due_at = NULL WHERE site_id = $1`, [kind]);
        } else {
          await insertActiveHold(kind, kind);
          await db.query(`UPDATE "BatteryHold" SET status = 'cancelled', restored_at = now(),
            restore_reason = 'reserve_changed', cancelled_observed_reserve = 45 WHERE site_id = $1 AND status = 'active'`, [kind]);
        }
        expect(await new AccountDeletionRepo().deleteAccount(kind)).not.toBe('awaiting_readback');
        expect(await countFor('User', 'id', kind)).toBe(0);
      }
    });

    it('blocks forced shared deletion but permits a handoff to a usable member', async () => {
      const db = local.database;
      const repo = new AccountDeletionRepo();
      await seedAccount('handoff-owner', 'handoff-home');
      await seedAccount('handoff-member', 'second-home');
      await db.query(`INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id)
        VALUES ('handoff-home', 'handoff-member', 'shared-handoff')`);
      await insertActiveHold('handoff-home', 'handoff-owner');
      await db.query(`UPDATE "BatteryHold" SET status = 'restored', restored_at = now() WHERE site_id = 'handoff-home'`);
      await expect(repo.deleteAccount('handoff-owner', ['handoff-home'])).rejects.toThrow('Invalid deletion selection');
      expect(await repo.deleteAccount('handoff-owner')).not.toBe('awaiting_readback');
      expect(await countFor('SiteMember', 'site_id', 'handoff-home')).toBe(1);
      expect(await repo.deleteAccount('handoff-member')).toBe('awaiting_readback');
    });

    it('refuses while Battery Saver is active with no other usable member and rolls everything back', async () => {
      await seedAccount('holding', 'site-c');
      await insertActiveHold('site-c', 'holding');

      await expect(new AccountDeletionRepo().deleteAccount('holding')).rejects.toBeInstanceOf(ActiveBatterySaverError);

      expect(await countFor('User', 'id', 'holding')).toBe(1);
      expect(await countFor('EnergyDayArchive', 'site_id', 'site-c')).toBe(1);
    });

    it('refuses while a Battery Saver start claim is held on a sole-member site', async () => {
      await local.database.query('DELETE FROM "BatteryHold" WHERE site_id = \'site-c\'');
      await local.database.query(
        `INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at) VALUES ('hw-site-c', $1::uuid, clock_timestamp() + interval '1 minute')`,
        [randomUUID()],
      );

      await expect(new AccountDeletionRepo().deleteAccount('holding')).rejects.toBeInstanceOf(ActiveBatterySaverError);
      expect(await countFor('User', 'id', 'holding')).toBe(1);
      expect(await countFor('Site', 'id', 'site-c')).toBe(1);
    });

    it('refuses while a start claim is held on a shared site whose other member cannot restore', async () => {
      const db = local.database;
      await seedAccount('claimer', 'site-claim');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'unusable\', NULL, \'revoked\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-claim\', \'unusable\', \'tesla-claim-2\')');
      await db.query(
        `INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at) VALUES ('hw-site-claim', $1::uuid, clock_timestamp() + interval '1 minute')`,
        [randomUUID()],
      );

      await expect(new AccountDeletionRepo().deleteAccount('claimer')).rejects.toBeInstanceOf(ActiveBatterySaverError);
      expect(await countFor('User', 'id', 'claimer')).toBe(1);
    });

    it('rejects a legacy selection without removing members or history', async () => {
      const db = local.database;
      await seedAccount('owner', 'site-everyone', 'Shared');
      await seedAccount('other', 'site-other-own', 'Other Own');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-everyone\', \'other\', \'tesla-everyone-2\')');
      await db.query('INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES (\'site-everyone\', \'other\')');
      await insertActiveHold('site-everyone', 'owner');
      await db.query('DELETE FROM "BatteryHold" WHERE site_id = \'site-everyone\'');

      await expect(new AccountDeletionRepo().deleteAccount('owner', ['site-everyone', 'not-mine']))
        .rejects.toThrow('Invalid deletion selection');
      expect(await countFor('User', 'id', 'owner')).toBe(1);
      expect(await countFor('SiteMember', 'site_id', 'site-everyone')).toBe(2);
      expect(await countFor('TrmnlInstallation', 'site_id', 'site-everyone')).toBe(2);
      expect(await countFor('EnergyDaySummary', 'site_id', 'site-everyone')).toBe(1);
      expect(await countFor('User', 'id', 'other')).toBe(1);
      expect(await countFor('Site', 'id', 'site-other-own')).toBe(1);
    });

    it('refuses to delete a shared site for everyone while Battery Saver is active, even with another usable member', async () => {
      const db = local.database;
      await seedAccount('o2', 'site-everyone-hold');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'m2\', \'rt-m2\', \'active\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-everyone-hold\', \'m2\', \'tesla-m2\')');
      await insertActiveHold('site-everyone-hold', 'o2');

      await expect(new AccountDeletionRepo().deleteAccount('o2', ['site-everyone-hold'])).rejects.toThrow('Invalid deletion selection');
      expect(await countFor('Site', 'id', 'site-everyone-hold')).toBe(1);
      expect(await countFor('SiteMember', 'site_id', 'site-everyone-hold')).toBe(2);
    });

    it('re-evaluates remaining members after waiting on a concurrent member deletion, and keeps the active hold guard', async () => {
      const db = local.database;
      await seedAccount('race-a', 'site-race');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'race-b\', \'rt-race-b\', \'active\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-race\', \'race-b\', \'tesla-race-b\')');
      await insertActiveHold('site-race', 'race-b');

      // Play member A's deletion by hand: lock the site and remove A, but do not commit yet.
      const first = await db.connect();
      try {
        await first.query('BEGIN');
        await first.query('SELECT id FROM "Site" WHERE id = \'site-race\' FOR UPDATE');
        await first.query('DELETE FROM "SiteMember" WHERE user_id = \'race-a\'');
        await first.query('DELETE FROM "User" WHERE id = \'race-a\'');

        // B's deletion starts while A is in flight and must block on the site lock.
        const second = new AccountDeletionRepo().deleteAccount('race-b');
        const settled = second.then(() => 'resolved', () => 'rejected');
        const deadline = Date.now() + 5000;
        for (;;) {
          const waiting = await db.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`);
          if (waiting.rows.length > 0) break;
          if (Date.now() > deadline) throw new Error('second deletion never waited on the site lock');
          await new Promise(resolve => setTimeout(resolve, 20));
        }

        await first.query('COMMIT');
        // A's committed deletion leaves B as the last usable member, so the hold blocks B.
        await expect(second).rejects.toBeInstanceOf(ActiveBatterySaverError);
        expect(await settled).toBe('rejected');
      } finally {
        first.release();
      }

      expect(await countFor('User', 'id', 'race-b')).toBe(1);
      expect(await countFor('Site', 'id', 'site-race')).toBe(1);
      expect(await countFor('BatteryHold', 'site_id', 'site-race')).toBe(1);
    });

    it('deletes the departing user\'s TRMNL installations even on a site they no longer belong to', async () => {
      const db = local.database;
      await seedAccount('trmnl-owner', 'site-trmnl');
      await seedAccount('trmnl-keeper', 'site-trmnl-other');
      // An installation left behind when the membership was removed (membership flag off).
      await db.query('INSERT INTO "TrmnlInstallation" (site_id, installed_by_user_id) VALUES (\'site-trmnl-other\', \'trmnl-owner\')');

      await new AccountDeletionRepo().deleteAccount('trmnl-owner');

      expect(await countFor('TrmnlInstallation', 'installed_by_user_id', 'trmnl-owner')).toBe(0);
      expect(await countFor('TrmnlInstallation', 'site_id', 'site-trmnl-other')).toBe(1);
    });

    it('makes a start claim wait while account deletion holds the site lock', async () => {
      const db = local.database;
      await seedAccount('claim-race', 'site-claim-race');
      const deletion = await db.connect();
      try {
        await deletion.query('BEGIN');
        await deletion.query('SELECT id FROM "Site" WHERE id = \'site-claim-race\' FOR UPDATE');

        const claim = new BatteryHoldRepo().claimStart('hw-site-claim-race', randomUUID());
        let claimed: boolean | undefined;
        void claim.then(value => { claimed = value; });
        const deadline = Date.now() + 5000;
        for (;;) {
          const waiting = await db.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND datname = current_database()`);
          if (waiting.rows.length > 0) break;
          if (Date.now() > deadline) throw new Error('claim never waited on the site lock');
          await new Promise(resolve => setTimeout(resolve, 20));
        }
        expect(claimed).toBeUndefined();

        await deletion.query('COMMIT');
        await expect(claim).resolves.toBe(true);
      } finally {
        deletion.release();
      }
    });

    it('refuses while a start claim is held on a shared site even when another usable member remains', async () => {
      const db = local.database;
      await seedAccount('claim-leaver', 'site-claim-shared');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'claim-stayer\', \'rt-cs\', \'active\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id) VALUES (\'site-claim-shared\', \'claim-stayer\', \'tesla-cs\')');
      await db.query(
        `INSERT INTO "BatteryHoldStartClaim" (claim_key, owner, expires_at) VALUES ('hw-site-claim-shared', $1::uuid, clock_timestamp() + interval '1 minute')`,
        [randomUUID()],
      );

      await expect(new AccountDeletionRepo().deleteAccount('claim-leaver')).rejects.toBeInstanceOf(ActiveBatterySaverError);
      expect(await countFor('User', 'id', 'claim-leaver')).toBe(1);
    });

    it('does not count a recently command-denied member as able to keep Battery Saver running', async () => {
      const db = local.database;
      await seedAccount('cmd-leaver', 'site-cmd-denied');
      await db.query('INSERT INTO "User" (id, refresh_token, auth_status) VALUES (\'cmd-readonly\', \'rt-ro\', \'active\')');
      await db.query('INSERT INTO "SiteMember" (site_id, user_id, tesla_energy_site_id, commands_denied_at) VALUES (\'site-cmd-denied\', \'cmd-readonly\', \'tesla-ro\', now())');
      await insertActiveHold('site-cmd-denied', 'cmd-leaver');

      const [overview] = await new AccountDeletionRepo().getSitesForDeletion('cmd-leaver');
      expect(overview.hasOtherUsableMember).toBe(false);
      await expect(new AccountDeletionRepo().deleteAccount('cmd-leaver')).rejects.toBeInstanceOf(ActiveBatterySaverError);

      // A denial older than a week no longer counts against them.
      await db.query(`UPDATE "SiteMember" SET commands_denied_at = now() - interval '8 days' WHERE user_id = 'cmd-readonly'`);
      const [later] = await new AccountDeletionRepo().getSitesForDeletion('cmd-leaver');
      expect(later.hasOtherUsableMember).toBe(true);
      await db.query(`UPDATE "SiteMember" SET access_suspended_at=now() WHERE user_id='cmd-readonly'`);
      const [suspended] = await new AccountDeletionRepo().getSitesForDeletion('cmd-leaver');
      expect(suspended.hasOtherUsableMember).toBe(false);
      await expect(new AccountDeletionRepo().deleteAccount('cmd-leaver')).rejects.toBeInstanceOf(ActiveBatterySaverError);
    });

    it('finishes without error when the account is already gone', async () => {
      await expect(new AccountDeletionRepo().deleteAccount('missing')).resolves.toEqual({
        deletedSiteIds: [],
        survivingSiteIds: [],
      });
    });
  });
});
