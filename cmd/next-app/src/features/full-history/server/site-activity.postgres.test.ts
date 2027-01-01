import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { Pool } from 'pg';
import { randomUUID } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { readHistoryAccess } from './history-access';
import { countActivityDay, recordSiteActivity, touchSiteActivity } from './site-activity';

// The shared app pool (src/lib/db) is pointed at the private test database, so touchSiteActivity's
// scan start (HistoryOnboardingRepo, which uses that pool) writes to the same schema.
const holder = vi.hoisted(() => ({ pool: undefined as Pool | undefined }));
vi.mock('@/lib/db', () => ({
  pool: new Proxy({}, {
    get(_target, prop) {
      const target = holder.pool!;
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  }),
}));

const socket = process.env.COMPACT_HISTORY_TEST_SOCKET;
const migrationDir = new URL('../../../../db-migrations/', import.meta.url);
const now = new Date('2026-12-01T18:00:00Z'); // 12:00 on 2026-12-01 in America/Chicago

describe.skipIf(!socket)('site activity on private local PostgreSQL', { timeout: 60000 }, () => {
  let pool: Pool;
  let admin: Pool;
  const database = `site_activity_test_${randomUUID().replaceAll('-', '')}`;

  beforeAll(async () => {
    if (!socket || !/^\/(?:private\/)?tmp\/compact-energy-pg-[A-Za-z0-9-]+$/.test(socket)
      || (statSync(socket).mode & 0o777) !== 0o700) throw new Error('Unsafe integration socket');
    admin = new Pool({ host: socket, port: 55439, database: 'postgres', user: process.env.USER });
    await admin.query(`CREATE DATABASE ${database}`);
    pool = new Pool({ host: socket, port: 55439, database, user: process.env.USER, max: 3 });
    holder.pool = pool;
    await pool.query(`DO $$ BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='anon') THEN BEGIN CREATE ROLE anon; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='authenticated') THEN BEGIN CREATE ROLE authenticated; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='service_role') THEN BEGIN CREATE ROLE service_role BYPASSRLS; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END; END IF;
        END $$;
      CREATE TABLE "User" (id text PRIMARY KEY, tesla_history_retry_after timestamptz,
        is_active boolean DEFAULT true, refresh_token text DEFAULT 'token', auth_status text DEFAULT 'active',
        tesla_refresh_state text DEFAULT 'ready');
      CREATE TABLE "Site" (id text PRIMARY KEY, timezone text, installed timestamptz NOT NULL, user_id text,
        tesla_connection_user_id text, history_backfill_from timestamptz);
      CREATE TABLE "Tariff" (id int PRIMARY KEY, site_id text, is_current boolean NOT NULL DEFAULT true);
      CREATE TABLE "TariffEffectivePeriod" (id int PRIMARY KEY, site_id text, tariff_id int);
      CREATE TABLE "EnergyDayArchive" (site_id text, day_start timestamptz, day_end timestamptz, status text, payload bytea,
        PRIMARY KEY (site_id, day_start));`);
    const apply = async (name: string) => pool.query(readFileSync(new URL(name, migrationDir), 'utf8'));
    await apply('20261201080355_history_backfill.sql');
    await apply('20261128115430_site_history_onboarding_and_solar_layout.sql');
    const gate = readdirSync(migrationDir).find(n => n.endsWith('_full_history_opt_in.sql'));
    if (!gate) throw new Error('Missing migration _full_history_opt_in.sql');
    await apply(gate);
  });

  beforeEach(async () => {
    await pool.query(`TRUNCATE "SiteHistoryOnboarding", "SiteHistoryBackfill", "EnergyDayArchive", "Tariff", "TariffEffectivePeriod" CASCADE;
      DELETE FROM "Site"; DELETE FROM "User";`);
  });

  afterAll(async () => {
    holder.pool = undefined;
    await pool?.end();
    if (admin) { try { await admin.query(`DROP DATABASE IF EXISTS ${database}`); } finally { await admin.end(); } }
  });

  async function seedSite(id: string, timezone: string | null = 'America/Chicago') {
    await pool.query(`INSERT INTO "Site" (id, timezone, installed, user_id) VALUES ($1, $2, '2024-01-10T06:00:00Z', NULL)`,
      [id, timezone]);
  }

  async function activity(id: string) {
    const { rows } = await pool.query<{ active_days: number; first_active_on: string | null; last_active_on: string | null }>(
      `SELECT active_days, first_active_on::text, last_active_on::text FROM "Site" WHERE id = $1`, [id]);
    return rows[0];
  }

  it('counts a site-local day once, however often it is opened', async () => {
    await seedSite('site-1');
    await touchSiteActivity('site-1', now);
    await touchSiteActivity('site-1', new Date('2026-12-01T20:00:00Z'));
    const row = await activity('site-1');
    expect(row.active_days).toBe(1);
    expect(row.first_active_on).toBe('2026-12-01');
    expect(row.last_active_on).toBe(row.first_active_on);
  });

  it("counts by the site's calendar, not UTC", async () => {
    await seedSite('site-1');
    // 23:30 on 2026-12-01 and 00:30 on 2026-12-02 in America/Chicago: two local days, one UTC day.
    expect(await recordSiteActivity(pool, 'site-1', new Date('2026-12-02T05:30:00Z'))).toBe(true);
    expect(await recordSiteActivity(pool, 'site-1', new Date('2026-12-02T06:30:00Z'))).toBe(true);
    const row = await activity('site-1');
    expect(row.active_days).toBe(2);
    expect(row.first_active_on).toBe('2026-12-01');
    expect(row.last_active_on).toBe('2026-12-02');
  });

  it('shares days across displays and app visits without reopening yesterday or opting in', async () => {
    await seedSite('shared');
    const display = (time: Date) => countActivityDay('shared', time, 'America/Chicago');
    await Promise.all([display(now), display(now), touchSiteActivity('shared', now)]);
    expect((await activity('shared')).active_days).toBe(1);
    const midnight = new Date('2026-12-02T06:00:00Z');
    await display(midnight);
    await display(new Date('2026-12-02T05:59:59Z'));
    await touchSiteActivity('shared', midnight);
    expect(await activity('shared')).toEqual({
      active_days: 2, first_active_on: '2026-12-01', last_active_on: '2026-12-02',
    });
    await pool.query(`INSERT INTO "User" (id) VALUES ('installer');
      UPDATE "Site" SET user_id='installer', tesla_connection_user_id='installer' WHERE id='shared';
      INSERT INTO "Tariff" (id, site_id) VALUES (1, 'shared');
      INSERT INTO "EnergyDayArchive" VALUES ('shared', '2026-12-01T06:00Z', '2026-12-02T06:00Z', 'complete', NULL)`);
    for (let day = 3; day <= 7; day++) await display(new Date(Date.UTC(2026, 11, day, 12)));
    expect(await touchSiteActivity('shared', new Date('2026-12-07T18:00Z'))).toMatchObject({ activeDays: 7, state: 'locked' });
    expect(await readHistoryAccess(pool, 'shared', new Date('2026-12-15T18:00Z'))).toMatchObject({ activeDays: 7, state: 'available' });
    expect((await pool.query(`SELECT history_opted_in_at FROM "Site" WHERE id='shared'`)).rows[0].history_opted_in_at).toBeNull();
  });

  it('counts nothing without a time zone', async () => {
    await seedSite('site-1', null);
    expect(await recordSiteActivity(pool, 'site-1', now)).toBe(false);
    expect(await touchSiteActivity('site-1', now)).toBeNull();
    expect(await activity('site-1')).toMatchObject({ active_days: 0, first_active_on: null });
    expect(await pool.query('SELECT 1 FROM "SiteHistoryOnboarding" WHERE site_id = $1', ['site-1']))
      .toMatchObject({ rowCount: 0 });
  });

  it('starts the solar layout scan on a counted day and leaves an existing scan alone', async () => {
    await seedSite('site-new');
    await touchSiteActivity('site-new', now);
    expect(await pool.query(
      `SELECT status, checked_until::text AS checked_until FROM "SiteHistoryOnboarding" WHERE site_id = 'site-new'`,
    )).toMatchObject({ rows: [{ status: 'active', checked_until: '2026-12-01' }] });

    await seedSite('site-done');
    await pool.query(`INSERT INTO "SiteHistoryOnboarding" (site_id, status, finish_reason, checked_until, oldest_checked)
      VALUES ('site-done', 'finished', 'layout_found', '2026-11-01', '2026-11-01')`);
    await touchSiteActivity('site-done', now);
    expect(await pool.query(`SELECT status FROM "SiteHistoryOnboarding" WHERE site_id = 'site-done'`))
      .toMatchObject({ rows: [{ status: 'finished' }] });
  });
});
